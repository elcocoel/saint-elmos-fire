import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { launchBrowser } from '../../../../tools/test-browser.mjs';
// Many panes and open files never starve the page's fetches, with Orca's live feed on. Run by test_streams_pool.py
// against the engine its scratch Orca world holds (streams_pool_world.py):
//   node streams_pool_e2e.mjs <base> <selected chat>,<chat beside>,... [chromium,webkit]
// A browser holds at most six HTTP/1.1 connections to one host, and an EventSource holds one while it is open. The
// window here needs more streams than that: the mic lease, the page's events, Orca's live feed, a watch for each pane
// beside the selected one and one for each open file. In Chromium and in WebKit (Fire's window is a WKWebView):
//   - with every stream open, none of them on the HTTP pool (all on the page's stream socket, /api/streams);
//   - a typed send reaches the engine (POST /api/turn answers), sent as soon as the window shows;
//   - an ordinary read answers (GET /api/health);
//   - the streams carry their frames: Orca's live state, each pane's watch snapshot, a file changed on disk in its viewer;
//   - a pane's close works: its x hides the chat (POST /api/chats/<id>/hide, which the pane waits on) and the pane goes;
//   - relaunched with the same panes (a new page on the same saved layout), a send at once answers again;
//   - no console error.

const require = createRequire(new URL('../../../../package.json', import.meta.url));
const playwright = require('playwright-core');

const base = (process.argv[2] ?? '').replace(/\/$/, '');
const [selected, ...beside] = (process.argv[3] ?? '').split(',').filter(Boolean);
const engines = (process.argv[4] ?? 'chromium,webkit').split(',').filter(Boolean);
if (!base || !selected || beside.length < 2) {
  console.error('usage: node streams_pool_e2e.mjs <base> <selected chat>,<chat beside>,<chat beside>[,...] [chromium,webkit]');
  process.exit(2);
}
const FILES = 2; // files open, each in its own pane: a watch each
const ANSWER_MS = 15_000;
// WebKit says the first of the page's viewport tag (a Chromium key it doesn't know); it isn't the page's error. The second:
// the last view of changes leaves while its socket still dials, and the next one dials its own (view-changes.ts), as at a
// boot on changed settings. Only that socket: the streams' own must never be cut.
const BENIGN = [/Viewport argument key "interactive-widget" not recognized/,
  /\/ws\/view-changes' failed: WebSocket is closed before the connection is established/];

const results = [];
const t0 = Date.now();
const ts = () => `${((Date.now() - t0) / 1000).toFixed(1)}s`;
const check = (name, ok, detail = '') => {
  results.push({ name, ok: !!ok });
  console.log(`${ok ? 'PASS' : 'FAIL'} [${ts()}] ${name}${detail ? ` — ${detail}` : ''}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(predicate, timeoutMs, stepMs = 100) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await predicate().catch(() => null);
    if (value) return value;
    await sleep(stepMs);
  }
  return null;
}

// The files: real files outside every workspace (FIRE_STREAMS_FILES, a folder the engine can read), read and watched by
// the engine for the selected chat.
const fileDir = fs.realpathSync(fs.mkdtempSync(path.join(process.env.FIRE_STREAMS_FILES || os.tmpdir(), 'fire-e2e-streams-')));
const files = [];
for (let i = 1; i <= FILES; i++) {
  const file = path.join(fileDir, `stream-${i}.md`);
  fs.writeFileSync(file, `# File ${i}\n\nfile ${i} first words\n`);
  files.push(file);
}

// One pane per chat and per file, in a row: the selected chat's pane first.
const g = (id, tab) => ({ id, activeTabId: tab, tabOrder: [tab], recentTabIds: [tab] });
const tabs = [selected, ...beside, ...files.map((file) => `file:${selected}:${file}`)];
const groups = Object.fromEntries(tabs.map((tab, i) => [`g${i + 1}`, g(`g${i + 1}`, tab)]));
const row = (from) => (from === tabs.length - 1 ? { type: 'leaf', groupId: `g${from + 1}` }
  : { type: 'split', direction: 'horizontal', first: { type: 'leaf', groupId: `g${from + 1}` }, second: row(from + 1), ratio: 1 / (tabs.length - from) });
const layout = JSON.stringify({ groups, layout: row(0), focusedGroupId: 'g1' });

/** One window of the page: the streams it holds, on the HTTP pool and on its stream socket, and what they carried. */
async function open(context, name) {
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !BENIGN.some((re) => re.test(m.text()))) errors.push(m.text()); });
  const http = new Set(); // EventSource requests (they ask for text/event-stream) not yet finished
  const socket = new Map(); // stream id -> path, open on the stream socket
  const carried = new Map(); // path -> frames received on the socket
  page.on('request', (r) => { if ((r.headers().accept ?? '').includes('text/event-stream')) http.add(r); });
  const done = (r) => http.delete(r);
  page.on('requestfinished', done);
  page.on('requestfailed', done);
  page.on('websocket', (ws) => {
    if (new URL(ws.url()).pathname !== '/api/streams') return;
    ws.on('framesent', ({ payload }) => {
      try {
        const frame = JSON.parse(payload);
        if (frame.op === 'open') socket.set(frame.id, new URL(frame.url, base).pathname);
        if (frame.op === 'close') socket.delete(frame.id);
      } catch { /* not ours */ }
    });
    ws.on('framereceived', ({ payload }) => {
      try {
        const frame = JSON.parse(payload);
        const at = socket.get(frame.id);
        if (at && frame.type === 'message') carried.set(at, [...(carried.get(at) ?? []), frame.data]);
      } catch { /* not ours */ }
    });
    ws.on('close', () => socket.clear());
  });
  const httpPaths = () => [...http].map((r) => new URL(r.url()).pathname);
  const count = () => `${http.size + socket.size} open: ${socket.size} on the stream socket, ${http.size} on the HTTP pool ${JSON.stringify(httpPaths())}`;
  await page.goto(`${base}/`);
  const composer = await page.waitForSelector('[data-tab-group-id][data-focused] .se-composer-textarea', { timeout: 30000 })
    .then(() => true, () => false);
  check(`${name}: the window shows the selected pane's composer`, composer);
  return { page, errors, http, socket, carried, httpPaths, count, name };
}

/** A typed send in the selected pane: its POST /api/turn's status, or 'no answer'. */
async function send(page, words) {
  const box = page.locator('[data-tab-group-id][data-focused] .se-composer-textarea');
  try {
    await box.click({ timeout: ANSWER_MS });
    await box.fill(words, { timeout: ANSWER_MS });
  } catch {
    return 'no composer';
  }
  const answered = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/turn' && r.request().method() === 'POST', { timeout: ANSWER_MS })
    .then((r) => r.status(), () => 'no answer');
  await page.keyboard.press('Enter');
  return answered;
}

const read = (page) => page.evaluate((ms) => Promise.race([
  fetch('/api/health').then((r) => r.status),
  new Promise((resolve) => setTimeout(() => resolve('no answer'), ms)),
]), ANSWER_MS);

async function run(name) {
  const browser = await launchBrowser(playwright[name], { headless: true });
  try {
    const context = await browser.newContext({ viewport: { width: 2400, height: 1000 } });
    await context.addInitScript((kept) => {
      if (localStorage.getItem('streams-e2e-seeded')) return; // a relaunch keeps what the window saved
      localStorage.setItem('streams-e2e-seeded', '1');
      localStorage.setItem('fire.home', 'orca');
      localStorage.setItem('fire.split-layout', kept);
    }, layout);
    // ── the window, with every pane: a send at once ──
    const w = await open(context, name);
    const status = await send(w.page, 'a send past every stream');
    check(`${name}: a send as soon as the window shows reaches the engine (POST /api/turn answers)`, status === 200,
      `status ${status} within ${ANSWER_MS / 1000} s; ${w.count()}`);
    const want = 3 + beside.length + FILES; // the lease, the events, Orca's live feed, the panes beside, the files
    await waitFor(async () => (w.http.size + w.socket.size >= want ? true : null), ANSWER_MS);
    const paths = [...w.socket.values(), ...w.httpPaths()];
    check(`${name}: the window opens ${want} streams (the lease, the events, Orca's live feed, ${beside.length} panes, ${FILES} files)`,
      w.http.size + w.socket.size >= want && paths.includes('/api/orca/live'), w.count());
    check(`${name}: none of them on the HTTP pool`, w.http.size === 0, JSON.stringify(w.httpPaths()));
    const health = await read(w.page);
    check(`${name}: an ordinary read answers (GET /api/health)`, health === 200, `status ${health} within ${ANSWER_MS / 1000} s`);

    // ── the streams carry their frames ──
    const live = await waitFor(async () => (w.carried.get('/api/orca/live') ?? []).some((d) => JSON.parse(d).type === 'state'), ANSWER_MS);
    check(`${name}: Orca's live feed is connected and carries its state`, live);
    const snapshots = await waitFor(async () => beside.every((id) => (w.carried.get(`/api/chats/${id}/watch`) ?? [])
      .some((d) => JSON.parse(d).event === 'watch_snapshot')), ANSWER_MS);
    check(`${name}: each pane beside has its chat's snapshot (its watch)`, snapshots);
    const viewer = w.page.locator(`[data-file-viewer="${files[0]}"]`).first();
    const shown = await viewer.waitFor({ timeout: ANSWER_MS }).then(
      () => waitFor(async () => ((await viewer.textContent()) ?? '').includes('file 1 first words'), ANSWER_MS), () => false);
    check(`${name}: the file shows in its viewer`, shown);
    const token = `file 1 changed ${name} ${Date.now()}`;
    fs.writeFileSync(files[0], `# File 1\n\n${token}\n`);
    check(`${name}: the file changed on disk changes in its viewer (its watch)`,
      await waitFor(async () => ((await viewer.textContent()) ?? '').includes(token), ANSWER_MS));
    fs.writeFileSync(files[0], '# File 1\n\nfile 1 first words\n');

    // ── a pane's close: the x hides its chat, and the pane goes when the engine answers ──
    const closing = beside[0];
    const tab = w.page.locator(`[data-testid="sortable-tab"][data-tab-id="${closing}"]`);
    const hidden = w.page.waitForResponse((r) => new URL(r.url()).pathname === `/api/chats/${closing}/hide`, { timeout: ANSWER_MS })
      .then((r) => r.status(), () => 'no answer');
    await tab.hover({ timeout: ANSWER_MS }).catch(() => {});
    await tab.locator('[data-tab-close-button]').click({ timeout: ANSWER_MS }).catch(() => {});
    const hideStatus = await hidden;
    const gone = await waitFor(async () => (await tab.count()) === 0, ANSWER_MS);
    check(`${name}: closing a pane works (POST /api/chats/<id>/hide answers, the pane goes)`, hideStatus === 200 && gone,
      `hide: ${hideStatus}; pane ${gone ? 'gone' : 'still there'}`);
    await sleep(1000); // the window saves its panes
    check(`${name}: no console error`, w.errors.length === 0, w.errors.slice(0, 5).join(' | '));
    await w.page.close();

    // ── relaunched with the same panes: a send at once ──
    const again = await open(context, name);
    const second = await send(again.page, 'a send at once after a relaunch');
    check(`${name}: relaunched with the same panes, a send at once reaches the engine`, second === 200,
      `status ${second} within ${ANSWER_MS / 1000} s; ${again.count()}`);
    const panes = await again.page.locator('[data-tab-group-id]').count();
    check(`${name}: the relaunch restored the panes (one closed)`, panes === tabs.length - 1, `${panes} panes; ${again.count()}`);
    check(`${name}: after the relaunch, none on the HTTP pool`, again.http.size === 0, JSON.stringify(again.httpPaths()));
    check(`${name}: no console error after the relaunch`, again.errors.length === 0, again.errors.slice(0, 5).join(' | '));
    await context.close();
  } finally {
    await browser.close();
  }
}

try {
  for (const name of engines) {
    await run(name);
    // The hidden chat back in this door's panel for the next browser (it keeps running all along).
    await fetch(`${base}/api/chats/${encodeURIComponent(beside[0])}/show`, { method: 'POST', headers: { Origin: base } }).catch(() => {});
  }
} finally {
  fs.rmSync(fileDir, { recursive: true, force: true });
}
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
