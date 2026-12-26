import { launchBrowser } from '../../../../tools/test-browser.mjs';
// Every pane is the user's and the agent's (@elmo/layout: sash.tsx, arrange.ts, arrange-view.tsx), in Fire's real page:
//   - at rest Fire's own layout draws no new sash (its splits are the panel's own edge; the rail and the usage strip size
//     themselves), so Fire looks as it did;
//   - an agent sizes the usage strip (layout.resize): a split sash appears between the frame and the strip; the hand drags
//     it, the keyboard moves it, a reload keeps it, a double-click gives the file's size back;
//   - an agent moves the panel after the panes (layout.move) and closes the strip (layout.hide); undo puts each back;
//   - no Arrange… in Appearance and no layout.arrange: arrange mode belongs to a door that turns it on, and its e2e lives with that door;
//   - no console error.
//   node layout_panes_e2e.mjs <base> [--shots <dir>]      (test_layout_panes.py runs it on the no-Orca fixture engine)
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';

const base = process.argv[2];
const shotsAt = process.argv.indexOf('--shots');
const shots = shotsAt > 0 ? process.argv[shotsAt + 1] : null;
if (shots) fs.mkdirSync(shots, { recursive: true });

let checks = 0;
const check = (ok, message) => { assert.ok(ok, message); checks += 1; console.log(`ok ${message}`); };
async function surface(action, args = {}) {
  const response = await fetch(`${base}/api/surface`, { method: 'POST', headers: { Origin: base, 'Content-Type': 'application/json' }, body: JSON.stringify({ operation: 'invoke', action, arguments: args }) });
  return response.json();
}

const browser = await launchBrowser(chromium, { headless: true, args: ['--disable-audio-output', '--js-flags=--max-old-space-size=512'] });
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, reducedMotion: 'reduce' });
await context.addInitScript(() => { localStorage.setItem('fire.panel-open', 'open'); });
const page = await context.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
const shoot = async (name) => {
  if (!shots) return;
  await page.waitForTimeout(250);
  await page.screenshot({ path: path.join(shots, `${name}.png`) });
};
const order = () => page.evaluate(() => {
  const row = document.querySelector('[data-layout-node="frame"]');
  return row ? [...row.children].map((el) => ['fm-rail', 'fm-sidebar', 'fm-main', 'fm-usage-strip'].find((c) => el.classList.contains(c))).filter(Boolean).join(' ') : null;
});
const splits = () => page.$$eval('[data-sash-size="split"]', (all) => all.map((s) => s.dataset.layoutSash));
const box = (selector) => page.evaluate((s) => { const r = document.querySelector(s)?.getBoundingClientRect(); return r ? { left: r.left, top: r.top, width: r.width, height: r.height } : null; }, selector);
const waitFor = async (fn, ms, what) => {
  const until = Date.now() + ms;
  for (;;) {
    const value = await fn();
    if (value) return value;
    if (Date.now() > until) throw new Error(`timed out: ${what}`);
    await page.waitForTimeout(100);
  }
};
/** A node's px on screen and its size now, as an agent reads them (layout.read's arranged tree). */
async function node(id) {
  const read = await surface('layout.read');
  const walk = (n) => (n.id === id ? n : (n.children ?? []).map(walk).find(Boolean));
  return walk(read.result.arranged.tree);
}

try {
  await page.goto(base);
  await page.locator('.fm-shell[data-layout]').waitFor({ timeout: 30000 });
  await surface('layout.switch', { name: 'fire' });
  await surface('layout.reset');

  // 1. at rest: Fire's own layout, no split sash
  check(await order() === 'fm-rail fm-sidebar fm-main', 'Fire\'s frame: rail, panel, panes');
  check((await splits()).length === 0, 'at rest Fire draws no split sash');
  await shoot('fire-at-rest');

  // 2. an agent sizes the usage strip: it has a size of its own now, so the split between the frame and it resizes
  const sized = await surface('layout.resize', { id: 'usage', px: 48 });
  check(sized.ok && sized.result.said === 'Usage is 48 px high.', `layout.resize said: ${sized.result?.said ?? sized.message}`);
  await waitFor(async () => (await splits()).includes('frame usage'), 5000, 'the frame|usage sash');
  const strip = await box('[data-layout-sash="frame usage"]');
  check(Math.abs((await node('usage')).px - 48) <= 1, 'the strip is 48 px high on screen');
  // the hand: grab off the line's centre, drag up 40 px; the strip grows by the hand's travel
  await page.mouse.move(strip.left + strip.width / 2, strip.top + strip.height / 2 + 2);
  await page.mouse.down();
  await page.mouse.move(strip.left + strip.width / 2, strip.top + strip.height / 2 - 18, { steps: 4 });
  await shoot('fire-split-held');
  await page.mouse.move(strip.left + strip.width / 2, strip.top + strip.height / 2 - 38, { steps: 4 });
  await page.mouse.up();
  const dragged = await node('usage');
  check(Math.abs(dragged.px - 88) <= 1 && dragged.size.px === dragged.px, `the drag left it 88 px, kept as its size (${JSON.stringify(dragged)})`);
  // the keyboard: focus, ArrowUp twice (one step each), let go
  await page.focus('[data-layout-sash="frame usage"]');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('ArrowUp');
  const keyed = await node('usage');
  check(keyed.px > dragged.px + 8, `the arrow keys moved it (${dragged.px} → ${keyed.px})`);
  // a reload keeps it
  await page.reload();
  await page.locator('.fm-shell[data-layout]').waitFor({ timeout: 30000 });
  await waitFor(async () => (await splits()).includes('frame usage'), 5000, 'the sash after a reload');
  check(Math.abs((await node('usage')).px - keyed.px) <= 1, 'a reload keeps the size');
  // a double-click: the file's size (its own) again, and no sash, since the strip sizes itself again
  await page.dblclick('[data-layout-sash="frame usage"]');
  await waitFor(async () => !(await splits()).length, 5000, 'the sash gone after the double-click');
  check((await node('usage')).size === 'own', 'double-click: the usage strip sizes itself again');

  // 3. an agent moves the panel after the panes, and closes the strip; undo puts each back
  const moved = await surface('layout.move', { id: 'panel', to: 'panes', where: 'after' });
  check(moved.ok && moved.result.said === 'Panel is after Panes now.', `layout.move said: ${moved.result?.said ?? moved.message}`);
  check(await waitFor(async () => (await order()) === 'fm-rail fm-main fm-sidebar', 5000, 'panel on the right'), 'the panel is on the right');
  const panel = await box('.fm-sidebar');
  const sash = await box('[data-sash-size="panel-width"]');
  check(Math.abs(sash.left + sash.width / 2 - panel.left) <= 1, 'its own edge followed it to its left side');
  await shoot('fire-panel-moved');
  const hidden = await surface('layout.hide', { id: 'usage' });
  check(hidden.ok && await waitFor(async () => !(await page.locator('.fm-usage-strip').count()), 5000, 'usage gone'), 'layout.hide closed the usage strip');
  let undone = await surface('undo');
  check(undone.ok && await waitFor(async () => (await page.locator('.fm-usage-strip').count()) > 0, 5000, 'usage back'), `undo brought the strip back (${undone.result?.said ?? undone.message})`);
  undone = await surface('undo');
  check(undone.ok && await waitFor(async () => (await order()) === 'fm-rail fm-sidebar fm-main', 5000, 'panel back'), 'undo put the panel back on the left');

  // 4. arrange mode is a door's own: the free-arranging door turns it on, Fire does not. Appearance has no Arrange…, and
  //    an agent has no layout.arrange; the sashes above stay.
  await page.click('[data-appearance-trigger]');
  await page.locator('.fm-menu').first().waitFor({ timeout: 5000 });
  check(!(await page.locator('.fm-menu [data-command="layout.arrange"]').count()) && !(await page.getByText('Arrange…').count()), 'Appearance has no Arrange…');
  await shoot('fire-appearance');
  await page.keyboard.press('Escape');
  const arrange = await surface('layout.arrange');
  check(!arrange.ok && !(await page.locator('.ml-arrange-bar').count()), `no layout.arrange in Fire (${arrange.code ?? arrange.message})`);
  check((await splits()).length === 0 && !(await page.locator('.ml-arrange-block').count()), 'Fire at rest');
  await shoot('fire-after');

  check(!errors.length, `no console error${errors.length ? `: ${errors.join(' | ')}` : ''}`);
  console.log(`layout panes (Fire): ${checks} checks passed`);
} catch (error) {
  console.error(error);
  if (shots) await page.screenshot({ path: path.join(shots, 'fire-failure.png') }).catch(() => {});
  process.exitCode = 1;
} finally {
  await surface('layout.reset').catch(() => {});
  await browser.close();
}
