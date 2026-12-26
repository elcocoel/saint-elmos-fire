import { launchBrowser } from '../../../../tools/test-browser.mjs';
// The window from a file, in the real page, driven the way a connected agent drives it
// (POST /api/surface, AGENCY.md / LAYOUTS.md): "put the panel on the right" clones fire, edits the copy's file and
// switches; the panel's edge and drag follow it; a broken file keeps the last good and says why (on screen, in
// layout.read and in <name>.error); undo puts Fire's own back; ctrl-alt-shift-escape always does.
//   node layouts_e2e.mjs <base> [--shots <dir>]      (test_layouts.py runs it on the no-Orca fixture engine)
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';

const base = process.argv[2];
const shotsAt = process.argv.indexOf('--shots');
const shots = shotsAt > 0 ? process.argv[shotsAt + 1] : null;
if (shots) fs.mkdirSync(shots, { recursive: true });
const theme = process.env.LAYOUT_E2E_THEME ?? 'saint-elmo';
const mode = process.env.LAYOUT_E2E_MODE ?? 'light';

let checks = 0;
const check = (ok, message) => { assert.ok(ok, message); checks += 1; };
const said = [];
async function surface(action, args = {}) {
  const response = await fetch(`${base}/api/surface`, { method: 'POST', headers: { Origin: base, 'Content-Type': 'application/json' }, body: JSON.stringify({ operation: 'invoke', action, arguments: args }) });
  const answer = await response.json();
  said.push({ action, args, ok: answer.ok, code: answer.code, said: answer.result?.said ?? answer.message, result: answer.result });
  return answer;
}

const browser = await launchBrowser(chromium, { headless: true, args: ['--disable-audio-output', '--js-flags=--max-old-space-size=512'] });
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, reducedMotion: 'reduce', colorScheme: mode });
await context.addInitScript(([theme, mode]) => {
  localStorage.setItem('constellation.appearance.themeId', theme);
  localStorage.setItem('constellation.appearance.mode', mode);
  localStorage.setItem('fire.panel-open', 'open');
}, [theme, mode]);
const page = await context.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
const shoot = async (name) => {
  if (!shots) return;
  await page.mouse.move(1438, 898);
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(shots, `${name}.png`) });
};
/** The frame row's parts, in order. */
const order = () => page.evaluate(() => {
  const row = document.querySelector('.fm-shell > [data-layout-node="frame"]');
  return row ? [...row.children].map((el) => ['fm-rail', 'fm-sidebar', 'fm-main'].find((c) => el.classList.contains(c))).filter(Boolean).join(' ') : null;
});
const box = (selector) => page.evaluate((s) => { const r = document.querySelector(s)?.getBoundingClientRect(); return r ? { left: Math.round(r.left), right: Math.round(r.right), width: Math.round(r.width) } : null; }, selector);
const toast = async () => (await page.locator('.fm-lifecycle-toast[role="status"]').allTextContents()).join(' | ');
const waitFor = async (fn, ms, what) => {
  const until = Date.now() + ms;
  for (;;) {
    const value = await fn();
    if (value) return value;
    if (Date.now() > until) throw new Error(`timed out: ${what}`);
    await page.waitForTimeout(150);
  }
};

try {
  await page.goto(base);
  await page.locator('.fm-shell[data-layout]').waitFor({ timeout: 30000 });
  // A chat in front (its dock holds the notice line): the app, then the first chat it lists.
  const home = page.locator('.fm-rail [data-home]').first();
  if (await home.count() && (await home.getAttribute('aria-pressed')) !== 'true') await home.click();
  await page.locator('.fm-sidebar [data-session-id]').first().click({ timeout: 30000 });
  await page.locator('.se-control-dock').waitFor({ timeout: 30000 });
  await surface('layout.switch', { name: 'fire' }); // a clean start whatever an earlier run left

  // 1. Fire's own: fire.json.
  check(await page.getAttribute('.fm-shell', 'data-layout') === 'fire', 'Fire starts on fire');
  check(await order() === 'fm-rail fm-sidebar fm-main', 'rail, panel, panes');
  const panelLeft = await box('.fm-sidebar');
  const sashLeft = await box('.fm-sash');
  const rail = await box('.fm-rail');
  check(sashLeft.width === 8 && sashLeft.left >= rail.right, 'the 8 px hit area stays clear of the rail');
  check(await page.locator('.fm-sash').evaluate((sash) => sash.parentElement.dataset.layoutNode === 'frame'), 'only the handle overlays the frame');
  check(Math.abs(sashLeft.left + sashLeft.width / 2 - panelLeft.right) <= 1, `the sash sits on the panel's right edge (${JSON.stringify({ panelLeft, sashLeft })})`);
  await shoot('1-fire');

  // 2. The agent reads, then copies fire.
  const read = await surface('layout.read');
  check(read.ok && read.result.shown === 'fire' && Object.keys(read.result.blocks).join(',') === 'rail,panel,panes,usage', 'layout.read lists the blocks');
  await fetch(`${base}/api/layouts/panel-right`, { method: 'DELETE', headers: { Origin: base } });
  const cloned = await surface('layout.clone', { name: 'fire', as: 'panel-right' });
  check(cloned.ok, `clone: ${cloned.message}`);
  const file = cloned.result.file;
  check(fs.existsSync(file), `the copy is a file: ${file}`);
  check(await page.getAttribute('.fm-shell', 'data-layout') === 'panel-right', 'the copy is on screen');
  check(await order() === 'fm-rail fm-sidebar fm-main', 'a copy looks the same');

  // 3. The agent edits the file: the panel after the panes. Fire redraws it by itself.
  const layout = JSON.parse(fs.readFileSync(file, 'utf8'));
  const row = layout.children[0].children;
  row.push(row.splice(row.findIndex((c) => c.id === 'panel'), 1)[0]);
  fs.writeFileSync(file, `${JSON.stringify(layout, null, 2)}\n`);
  const t0 = Date.now();
  await waitFor(async () => (await order()) === 'fm-rail fm-main fm-sidebar', 6000, 'the edit to redraw');
  const redrawMs = Date.now() - t0;
  check(redrawMs < 4000, `redrawn from the file within the re-read (${redrawMs} ms)`);
  const switched = await surface('layout.switch', { name: 'panel-right' });
  check(switched.ok, `switch: ${switched.message}`);
  const panelRight = await box('.fm-sidebar');
  const sashRight = await box('.fm-sash');
  check(panelRight.right === 1440, `the panel reaches the window's right edge (${JSON.stringify(panelRight)})`);
  check(Math.abs(sashRight.left + sashRight.width / 2 - panelRight.left) <= 1, `the sash sits on the panel's left edge (${JSON.stringify({ panelRight, sashRight })})`);
  const hairline = await page.evaluate(() => getComputedStyle(document.querySelector('.fm-sidebar')).boxShadow);
  check(/inset/.test(hairline) && !/-1px/.test(hairline), `the panel's hairline faces the panes (${hairline})`);
  await shoot('2-panel-right');

  // The drag runs the other way on the right: the edge moves left, the panel grows.
  const sash = page.locator('.fm-sash');
  const sb = await sash.boundingBox();
  await page.mouse.move(sb.x + sb.width / 2, sb.y + 200);
  await page.mouse.down();
  await page.mouse.move(sb.x + sb.width / 2 - 60, sb.y + 200, { steps: 4 });
  await page.mouse.up();
  const dragged = await box('.fm-sidebar');
  check(dragged.width === panelRight.width + 60 && dragged.right === 1440, `dragged 60 px left: the panel is 60 px wider (${panelRight.width} → ${dragged.width})`);
  await sash.dblclick();
  await waitFor(async () => (await box('.fm-sidebar')).width === panelRight.width, 2000, 'double-click to bring the usual width back');
  // The rail's button folds and unfolds it, as on the left.
  await page.locator('.fm-rail button[aria-label="Hide panel"]').click();
  await waitFor(async () => (await order()) && (await page.getAttribute('.fm-shell', 'data-panel')) === 'closed', 2000, 'the fold');
  check((await box('.fm-main')).right === 1440, 'folded: the panes reach the window\'s edge');
  await page.locator('.fm-rail button[aria-label="Show panel"]').click();
  await waitFor(async () => (await box('.fm-sidebar')).width === panelRight.width, 2000, 'the unfold');

  // 4. A broken edit never draws: the last good stays, and the reason is said, read back and written beside the file.
  const broken = JSON.parse(fs.readFileSync(file, 'utf8'));
  broken.children[0].children[0].content = { block: 'clock' };
  fs.writeFileSync(file, `${JSON.stringify(broken, null, 2)}\n`);
  const notice = await waitFor(async () => { const t = await toast(); return /has a problem/.test(t) ? t : null; }, 6000, 'the notice about the broken file');
  check(notice.includes('Your layout “panel-right” has a problem, so Fire kept the last good one: frame › rail: Fire has no block called “clock”.'), `the notice says why: ${notice}`);
  check(await order() === 'fm-rail fm-main fm-sidebar', 'the last good layout stays');
  const errorFile = file.replace(/\.json$/, '.error');
  await waitFor(async () => fs.existsSync(errorFile), 3000, 'the .error file');
  check(fs.readFileSync(errorFile, 'utf8').includes('Fire has no block called “clock”'), 'the reason is in panel-right.error');
  const readBroken = await surface('layout.read');
  check(/no block called “clock”/.test(readBroken.result.shownProblem ?? ''), 'layout.read says why');
  const refused = await surface('layout.switch', { name: 'panel-right' });
  check(!refused.ok && refused.code === 'layout_broken', 'switching to it is refused with the reason');
  await shoot('3-broken-kept');
  // A file that tries to run code is refused the same way.
  const mod = JSON.parse(fs.readFileSync(file, 'utf8'));
  mod.children[0].children[0].content = { mod: 'clippy' };
  fs.writeFileSync(file, `${JSON.stringify(mod, null, 2)}\n`);
  const modRefused = await surface('layout.switch', { name: 'panel-right' });
  check(!modRefused.ok && /Fire runs no mods and a layout is data only/.test(modRefused.message), 'a mod is refused: data only');
  // Fixed: it draws again and the error file goes.
  fs.writeFileSync(file, `${JSON.stringify(layout, null, 2)}\n`);
  await waitFor(async () => !fs.existsSync(errorFile), 6000, 'the .error file to go once the file is good');

  // 5. undo: Fire's own layout is back (the copy was edited, so it stays).
  const undone = await surface('undo');
  check(undone.ok && /Undone: the copy panel-right/.test(undone.result.said), `undo: ${undone.result?.said ?? undone.message}`);
  check(await page.getAttribute('.fm-shell', 'data-layout') === 'fire' && await order() === 'fm-rail fm-sidebar fm-main', 'undo put Fire\'s own back');
  check(fs.existsSync(file), 'an edited copy is kept');
  await shoot('4-undo');

  // 6. The fixed key: whatever is on screen, Fire's own comes back.
  const again = await surface('layout.switch', { name: 'panel-right' });
  check(again.ok && again.result.said === 'Fire shows the layout “panel-right” now.', `switch again: ${again.result?.said}`);
  await page.locator('.fm-main').click({ position: { x: 300, y: 300 } });
  await page.keyboard.press('Control+Alt+Shift+Escape');
  await waitFor(async () => (await page.getAttribute('.fm-shell', 'data-layout')) === 'fire', 2000, 'the key back');
  const keyNotice = await waitFor(async () => { const t = await toast(); return /own layout is back/.test(t) ? t : null; }, 3000, 'the key\'s notice');
  check(keyNotice.includes('Fire\'s own layout is back. Yours is kept: “panel-right”.'), `the key says so: ${keyNotice}`);
  await shoot('5-key-back');

  // A reload keeps the choice (fire, after the key).
  await page.reload();
  await page.locator('.fm-shell[data-layout]').waitFor();
  check(await page.getAttribute('.fm-shell', 'data-layout') === 'fire', 'a reload keeps Fire\'s own');
  // Custom frames use the same sash. Its hit area follows the track, even when its
  // offset includes a weighted track or the shared boundary runs horizontally.
  const custom = await surface('layout.clone', { name: 'fire', as: 'sash-layout' });
  check(custom.ok, `clone for sash cases: ${custom.message}`);
  const customFile = custom.result.file;
  const customLayout = (type, resizable = true) => ({ id: 'root', type, resizable, children: [
    { id: 'panes', type: 'block', size: { weight: 1 }, content: { block: 'panes' } },
    { id: 'panel', type: 'block', size: { px: 240 }, min: 220, max: 320, content: { block: 'panel' } },
    { id: 'usage', type: 'block', size: { weight: 1 }, content: { block: 'usage' } },
  ] });
  const writeCustom = (type, resizable) => fs.writeFileSync(customFile, JSON.stringify(customLayout(type, resizable)));
  writeCustom('row');
  await page.locator('.fm-shell[data-layout="sash-layout"][data-layout-axis="row"]').waitFor();
  const middlePanel = await page.locator('.fm-sidebar').boundingBox();
  const middleSash = await page.locator('[data-sash-size="panel-width"]').boundingBox();
  check(Math.abs(middleSash.x + middleSash.width / 2 - middlePanel.x) <= 1, 'a weighted neighbor can precede the sash');
  await page.mouse.move(middleSash.x + middleSash.width / 2, middleSash.y + 120);
  await page.mouse.down();
  await page.mouse.move(middleSash.x + middleSash.width / 2 - 25, middleSash.y + 120, { steps: 5 });
  const movedSash = await page.locator('[data-sash-size="panel-width"]').boundingBox();
  check(Math.abs(middleSash.x - movedSash.x - 25) <= 1, 'the sash follows the pointer between weighted neighbors');
  await page.mouse.move(middleSash.x - 150, middleSash.y + 120, { steps: 5 });
  await page.mouse.up();
  check((await box('.fm-sidebar')).width === 320, 'weighted middle panel drags to its layout maximum');
  await page.locator('[data-sash-size="panel-width"]').dblclick();

  writeCustom('column');
  const horizontal = page.locator('[data-sash-size="panel-height"]');
  await horizontal.waitFor();
  const stackedPanel = await page.locator('.fm-sidebar').boundingBox();
  const stackedSash = await horizontal.boundingBox();
  check(Math.abs(stackedSash.y + stackedSash.height / 2 - stackedPanel.y) <= 1, 'a column sash meets the top edge of the panel');
  check(await horizontal.evaluate(el => getComputedStyle(el).cursor) === 'row-resize', 'the column sash has a vertical resize cursor');
  await page.mouse.move(stackedSash.x + 100, stackedSash.y + stackedSash.height / 2);
  await page.mouse.down();
  await page.mouse.move(stackedSash.x + 100, stackedSash.y - 150, { steps: 5 });
  await page.mouse.up();
  check((await page.locator('.fm-sidebar').boundingBox()).height === 320, 'dragging up grows the panel height');
  await page.reload();
  await horizontal.waitFor();
  check((await page.locator('.fm-sidebar').boundingBox()).height === 320, 'the column remembers its height after reload');
  await horizontal.dblclick();
  check((await page.locator('.fm-sidebar').boundingBox()).height === 240, 'the column resets to its layout height');
  writeCustom('column', false);
  await horizontal.waitFor({ state: 'detached' });
  check(await horizontal.count() === 0, 'resizable false removes that sash');
  check(errors.length === 0, `no page errors: ${errors.join(' | ')}`);
  if (shots) fs.writeFileSync(path.join(shots, 'said.json'), `${JSON.stringify(said.map(({ result, ...rest }) => ({ ...rest, file: result?.file })), null, 2)}\n`);
  console.log(`layouts e2e: ${checks} checks passed`);
} finally {
  await browser.close();
}
