#!/usr/bin/env node
import { launchBrowser } from '../test-browser.mjs';
// The walk: the user's real use of Fire on a live Orca, one whole-window screenshot per step, each compared pixel for
// pixel with an approved baseline (walk-baselines/), plus cheap structural checks at every step. Run by
// apps/fire/tests/e2e/test_walk.py inside a scratch Orca world (tools/scratch-orca.sh run ...), which starts the engine
// with Fire's live connection on and launches the three chats; README.md says how to run and approve it.
//
//   node tools/ui-gate/walk.mjs --base http://127.0.0.1:<port>/ --chats <a>,<b>,<c> --out <dir> [--approve] [--steps 02,03]
//
// Writes <out>/index.html (baseline / this run / diff per step), regions.json, shots/{before,after,diff}/, distance/,
// and new-chats.json (the chats the walk started, for the caller to close). --approve rewrites the baselines with this
// run's screenshots (a deliberate change). Exit 0: every step identical to its baseline and every check held.
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { compare, holdStill, page as reportPage, settle } from './still.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '../..');
const require = createRequire(path.join(REPO, 'package.json'));
const { chromium } = require('playwright-core');

const args = process.argv.slice(2);
const opt = (name, fallback) => { const i = args.indexOf(`--${name}`); return i < 0 ? fallback : args[i + 1]; };
const flag = (name) => args.includes(`--${name}`);
const BASE = opt('base');
const [A, B, C] = (opt('chats') ?? '').split(',').filter(Boolean);
if (!BASE || !C) { console.error('Give --base <engine url> and --chats <a>,<b>,<c> (see the header of tools/ui-gate/walk.mjs).'); process.exit(2); }
const OUT = path.resolve(opt('out', path.join(REPO, '.gate/walk/run')));
const BASELINES = path.resolve(opt('baselines', path.join(HERE, 'walk-baselines')));
const APPROVE = flag('approve');
const ONLY = opt('steps') ? opt('steps').split(',') : null;
const CAP_S = 600; // the whole walk
const HEIGHT = 900;
const t0 = Date.now();
const log = (...m) => console.log(`[walk ${((Date.now() - t0) / 1000).toFixed(0)}s]`, ...m);
setTimeout(() => { console.error(`walk: the ${CAP_S}s cap was reached; stopping.`); process.exit(3); }, CAP_S * 1000).unref();

// ---------------------------------------------------------------- what is checked at every step
/** Per pane: its composers on screen, the ladder's rung, the voice chip and the + on it, overlaps in its control row. */
const audit = (page) => page.evaluate(() => {
  const visible = (el) => !!el && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
  const hit = (a, b) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > 0.5 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 0.5;
  const ROW = ['.fm-attach-plus-host button', '.fm-permission-trigger', '.fm-context-wheel', '.fm-model-trigger', '.fm-voice-chip', '.se-composer-send', '.se-composer-turn-stop', '.fm-composer-tab'];
  return [...document.querySelectorAll('[data-tab-group-id]')].filter(visible).map((pane) => {
    const docks = [...pane.querySelectorAll('.se-control-dock')].filter(visible);
    const dock = docks[0];
    const overlaps = [];
    if (dock) {
      const items = ROW.map((sel) => [sel, dock.querySelector(sel)]).filter(([, el]) => visible(el));
      for (let i = 0; i < items.length; i++) for (const [other, el] of items.slice(i + 1)) {
        if (hit(items[i][1].getBoundingClientRect(), el.getBoundingClientRect())) overlaps.push(`${items[i][0]} overlaps ${other}`);
      }
    }
    return { pane: pane.getAttribute('data-tab-group-id'), docks: docks.length, rung: dock?.dataset.fmSqueeze ?? null,
      voice: visible(dock?.querySelector('.fm-voice-chip')), plus: visible(dock?.querySelector('.fm-attach-plus-host button')),
      staged: visible(dock?.querySelector('.fm-attach-strip-host .fm-attach-strip')),
      folded: dock?.dataset.fmFolded === 'true', meter: visible(dock?.querySelector('.fm-composer-tab')), overlaps };
  });
});

/** Fire keeps one composer, on the focused pane (WatchedPaneState.tsx): one in the window, none in another pane. Its
 *  row carries the voice chip and the +, except on the Folded rung, where the meter stands for the row. */
function problems(panes, expect) {
  const out = [];
  if (expect.panes != null && panes.length !== expect.panes) out.push(`${panes.length} panes (expected ${expect.panes})`);
  if (!expect.composer) return out;
  const total = panes.reduce((n, p) => n + p.docks, 0);
  if (total !== 1) out.push(`${total} composers in the window${panes.length > 1 ? ` (${panes.map((p) => p.docks).join(' + ')} by pane)` : ''}`);
  const p = panes.find((x) => x.docks > 0);
  if (!p) return out;
  if (!['0', '1', '2', '3'].includes(p.rung)) out.push('the composer has no ladder rung');
  if (p.folded) {
    if (!p.meter) out.push('folded, without its meter');  // Folded: the control row (voice chip, +) is behind the meter
  } else {
    if (!p.voice) out.push('no voice chip on the composer');
    if (!p.plus) out.push('no + on the composer');
  }
  out.push(...p.overlaps);
  if (expect.staged !== undefined && p.staged !== expect.staged) out.push(`the staged attachment is ${p.staged ? 'shown' : 'missing'}`);
  return out;
}

/** The rail top to bottom: each child of .fm-rail as a short label (its buttons' names), so the order can be read. */
const railOrder = (page) => page.evaluate(() => [...(document.querySelector('.fm-rail')?.children ?? [])].map((el) => {
  if (!el.getClientRects().length) return null;
  const cls = [...el.classList].find((c) => c.startsWith('fm-rail')) ?? el.tagName.toLowerCase();
  const names = [...el.querySelectorAll('button'), ...(el.matches('button') ? [el] : [])].map((b) => b.getAttribute('aria-label') || b.textContent.trim()).filter(Boolean);
  return names.length ? `${cls}: ${names.join(', ')}` : cls;
}).filter(Boolean));

// ---------------------------------------------------------------- moving through the window as the user does
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function showRows(page) {
  const row = page.locator(`.fm-row[data-session-id="${A}"]`).first();
  if (await row.isVisible()) return;
  await page.locator('.fm-row--workspace').first().click(); // the workspace starts folded
  await row.waitFor({ state: 'visible', timeout: 15000 });
}
/** Click a chat's row in the panel; then the pane shows it, and its live journal (which brings the live composer) is in. */
async function open(page, chat) {
  await showRows(page);
  await page.locator(`.fm-row[data-session-id="${chat}"]`).first().click();
  await page.locator(`[role="tab"][data-tab-id="${chat}"][aria-selected="true"]`).first().waitFor({ timeout: 15000 });
  await page.locator('.fm-model-trigger').first().waitFor({ timeout: 15000 });
  await sleep(2000);
}
const started = [];
async function newChat(page) {
  const before = new Set(await page.locator('[role="tab"][data-tab-id]').evaluateAll((els) => els.map((el) => el.getAttribute('data-tab-id'))));
  await page.locator('[aria-label="New tab"]').first().click();
  await page.locator('.fm-tab-new-item[title^="New Codex chat"]').first().click({ timeout: 15000 });
  const handle = await page.waitForFunction((known) => {
    const tab = document.querySelector('[role="tab"][data-tab-id][aria-selected="true"]');
    const id = tab?.getAttribute('data-tab-id');
    return id && !known.includes(id) ? id : null;
  }, [...before], { timeout: 90000 });
  const chat = await handle.jsonValue();
  started.push(chat);
  fs.writeFileSync(path.join(OUT, 'new-chats.json'), JSON.stringify(started));
  await page.locator('.fm-model-trigger').first().waitFor({ timeout: 15000 });
  await sleep(2000);
}
async function split(page, chat) {
  // drag the chat's row from the panel into the right of the open pane (apps/fire/tests/e2e/two_doors_e2e.mjs's splitWith)
  const row = page.locator(`.fm-row[data-session-id="${chat}"]`).first();
  await row.scrollIntoViewIfNeeded();
  const r = await row.boundingBox();
  const body = await page.locator('[data-tab-group-body-id]').first().boundingBox();
  await page.mouse.move(r.x + r.width / 2, r.y + r.height / 2);
  await page.mouse.down();
  const tx = body.x + body.width - 20, ty = body.y + body.height / 3;
  for (let i = 1; i <= 20; i++) await page.mouse.move(r.x + (tx - r.x) * i / 20, r.y + (ty - r.y) * i / 20);
  await sleep(200);
  await page.mouse.up();
  await page.waitForFunction(() => document.querySelectorAll('[data-tab-group-id]').length === 2, null, { timeout: 8000 });
  await sleep(2000);
}
const width = (w) => async (page) => { await page.setViewportSize({ width: w, height: HEIGHT }); await sleep(300); };

// name, what the user does, what must hold after (panes on screen; a composer in each; the staged attachment)
const STEPS = [
  ['open-fire', async () => {}, { composer: false }],
  ['select-chat', (p) => open(p, A), { panes: 1, composer: true }],
  ['switch-chat', (p) => open(p, B), { panes: 1, composer: true }],
  ['switch-back', (p) => open(p, A), { panes: 1, composer: true }],
  ['never-opened-chat', (p) => open(p, C), { panes: 1, composer: true }],
  ['new-chat', (p) => newChat(p), { panes: 1, composer: true }],
  ['attachment-staged', async (p) => {
    await open(p, A);
    await p.locator('.fm-attach-input').first().setInputFiles({ name: 'note.txt', mimeType: 'text/plain', buffer: Buffer.from('a staged file') });
    await p.locator('.fm-attach-strip-host .fm-attach-strip').first().waitFor({ timeout: 15000 });
  }, { panes: 1, composer: true, staged: true }],
  ['attachment-switch-away', (p) => open(p, B), { panes: 1, composer: true, staged: false }],
  ['attachment-switch-back', (p) => open(p, A), { panes: 1, composer: true, staged: true }],
  ['width-1024', width(1024), { panes: 1, composer: true }],
  ['width-760', width(760), { panes: 1, composer: true }],
  ['width-600', width(600), { panes: 1, composer: true }],
  ['split-two-chats', async (p) => { await width(1440)(p); await split(p, B); }, { panes: 2, composer: true }],
  ['rail-section', async (p) => {
    await p.locator('button[aria-label="Search"]').click();
    const search = p.locator('[data-home-section-view="search"]');
    const timeout = 15000;
    await Promise.all([
      search.getByRole('list', { name: 'Recent workspaces', exact: true }).getByRole('listitem').first().waitFor({ timeout }),
      search.getByRole('list', { name: 'Recent tabs', exact: true }).getByRole('listitem').first().waitFor({ timeout }),
      search.getByRole('heading', { name: 'Quick actions', exact: true }).waitFor({ timeout }),
    ]);
  }, { panes: 2, composer: true }],
  ['rail-back', async (p) => { await p.locator('.fm-rail-homes button[aria-label="Orca\'s chats"]').click(); await sleep(1500); }, { panes: 2, composer: true }],
  ['dark', async (p) => {
    await p.locator('button[aria-label="Appearance"]').click();
    await p.getByRole('menu', { name: 'Appearance' }).getByText('Dark', { exact: true }).click();
    await p.keyboard.press('Escape');
    if (await p.getByRole('menu', { name: 'Appearance' }).count()) await p.locator('button[aria-label="Appearance"]').click();
    await sleep(800);
  }, { panes: 2, composer: true }],
].map(([name, act, expect], i) => ({ id: `${String(i + 1).padStart(2, '0')}-${name}`, name, act, expect }));

// ---------------------------------------------------------------- main
async function main() {
  for (const d of ['before', 'after', 'diff']) fs.mkdirSync(path.join(OUT, 'shots', d), { recursive: true });
  fs.mkdirSync(path.join(OUT, 'distance'), { recursive: true });
  fs.mkdirSync(BASELINES, { recursive: true });
  fs.writeFileSync(path.join(OUT, 'new-chats.json'), '[]');
  const browser = await launchBrowser(chromium, { headless: true, args: ['--disable-audio-output', '--force-color-profile=srgb', '--disable-lcd-text', '--disable-gpu', '--disable-partial-raster', '--js-flags=--max-old-space-size=512'] });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: HEIGHT }, deviceScaleFactor: 1, reducedMotion: 'reduce', colorScheme: 'light', timezoneId: 'UTC', locale: 'en-US' });
  // Settings › Sidebar: the baselines show Fire's earlier panel ('fire'); FIRE_WALK_ORGANIZER=orca walks Orca's organization.
  const organizer = process.env.FIRE_WALK_ORGANIZER === 'orca' ? 'orca' : 'fire';
  await ctx.addInitScript((value) => {
    try { localStorage.setItem('fire.home', 'orca'); localStorage.setItem('fire.sidebar.organizer', value); } catch { /* none */ }
  }, organizer);
  await holdStill(ctx);
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  // What differs by machine, not by change: the composer's machine and folder line, and the usage and models strip.
  const mask = [page.locator('.fm-where-host'), page.locator('footer.fm-usage-strip')];
  const results = [];
  let broken = null;
  await page.goto(BASE);
  await page.locator('.fm-row--workspace').first().waitFor({ timeout: 30000 });
  // the rail is in: Orca's sections (Search among them, from the live world) and the connections (the homes)
  await page.locator('.fm-rail button[aria-label="Search"]').waitFor({ timeout: 30000 });
  await page.locator('.fm-rail-homes button').first().waitFor({ timeout: 30000 });
  const rail = await railOrder(page);
  log(`the rail, top to bottom: ${rail.join(' | ')}`);
  for (const step of STEPS) {
    const r = { id: step.id, scene: step.name, theme: 'fire', mode: step.name === 'dark' ? 'dark' : 'light', regions: [], changed: 0 };
    results.push(r);
    if (broken) { r.problem = `not reached (${broken})`; r.pass = false; continue; }
    const at = Date.now();
    try {
      await step.act(page);
      await page.mouse.move(2, HEIGHT - 2); // the pointer parked
      await page.evaluate(() => document.fonts.ready);
      const { png, settled } = await settle(page, { first: 600, shot: { mask, maskColor: '#7f7f7f' } });
      const viewport = page.viewportSize();
      Object.assign(r, { width: viewport.width, height: viewport.height, png });
      const found = problems(await audit(page), step.expect);
      if (!settled) found.push('the window never settled (three identical screenshots in a row)');
      if (errors.length) found.push(`page errors: ${errors.splice(0).slice(0, 2).join('; ')}`);
      r.checks = found;
    } catch (e) {
      broken = `${step.id}: ${e.message.split('\n')[0]}`;
      r.problem = broken; r.pass = false;
      try { r.png = await page.screenshot({ type: 'png' }); } catch { /* gone */ }
    }
    log(`${step.id} (${((Date.now() - at) / 1000).toFixed(1)}s)${r.checks?.length ? `: ${r.checks.join('; ')}` : ''}`);
  }
  // compare every step with its baseline (or, approving, make this run the baseline)
  const pairs = [];
  for (const r of results) {
    if (!r.png) continue;
    const file = path.join(BASELINES, `${r.id}.png`);
    if (APPROVE && !r.problem && (!ONLY || ONLY.some((s) => r.id.startsWith(s)))) fs.writeFileSync(file, r.png);
    fs.writeFileSync(path.join(OUT, 'shots/after', `${r.id}.png`), r.png);
    if (!fs.existsSync(file)) { r.problem ??= 'no approved baseline (run with --approve)'; continue; }
    const before = fs.readFileSync(file);
    fs.writeFileSync(path.join(OUT, 'shots/before', `${r.id}.png`), before);
    pairs.push({ r, before, after: r.png, zones: [] });
  }
  const compared = await compare(browser, pairs);
  pairs.forEach(({ r }, i) => {
    const c = compared[i];
    fs.writeFileSync(path.join(OUT, 'shots/diff', `${r.id}.png`), Buffer.from(c.diff, 'base64'));
    fs.writeFileSync(path.join(OUT, 'distance', `${r.id}.png`), Buffer.from(c.half, 'base64'));
    Object.assign(r, { compared: true, changed: c.count, outside: c.count, regions: c.regions, sizeDiffers: c.sizeDiffers });
  });
  await browser.close();
  for (const r of results) {
    const notes = [r.problem, ...(r.checks ?? []), r.sizeDiffers ? 'the window size differs from the baseline' : null].filter(Boolean);
    r.problem = notes.join(' · ');
    r.expect = 'identical to the approved baseline; one composer per pane with its rung, voice chip and +, nothing overlapping';
    r.pass = !r.problem && r.changed === 0;
    delete r.png; delete r.checks;
  }
  const failed = results.filter((r) => !r.pass);
  const secs = ((Date.now() - t0) / 1000).toFixed(0);
  const summary = `${results.length} steps in ${secs}s: ${results.length - failed.length} pass, ${failed.length} fail.${APPROVE ? ' Baselines rewritten from this run.' : ''} Before = the approved baseline (tools/ui-gate/walk-baselines), after = this run.`;
  fs.writeFileSync(path.join(OUT, 'regions.json'), JSON.stringify({ base: BASE, chats: [A, B, C], started, rail, summary, results }, null, 1));
  fs.writeFileSync(path.join(OUT, 'index.html'), reportPage(results, { title: 'the walk', summary }));
  for (const r of results) console.log(`${r.pass ? 'ok  ' : 'FAIL'} ${r.id}: ${!r.compared ? 'not compared' : r.changed ? `${r.changed} px changed` : 'identical'}${r.problem ? ` (${r.problem})` : ''}`);
  console.log(`\n${summary}\nreport: ${path.join(OUT, 'index.html')}`);
  process.exit(failed.length ? 1 : 0);
}
main().catch((e) => { console.error(e.stack || e.message); process.exit(1); });
