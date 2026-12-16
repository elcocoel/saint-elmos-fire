// The two-door e2e: Fire's page on two test ports is two doors, and the engine's
// mic lease (engine/fire_engine/lease.py, packages/composer-voice/src/door-lease.ts) decides which one hears.
//   node two_doors_e2e.mjs <door A base> <door B base> <silent.wav>
// Two browsers, so two windows, each visible and each elected by Fire's own per-origin tab election:
// only the lease can keep them from both streaming. The fake mic plays silence, so nothing is ever
// said into a chat.
// Road item A11 (a chat's state stays visible in a pane that isn't selected): before the split, the
// Codex chat is given a command it must ask about. After the split it sits in the pane that isn't selected, which shows
// the approval card; one click on Allow there answers that chat. Then that chat gets a long turn and a message queued
// behind it; with the other pane selected again, the unselected pane shows the queued card, and one click on Delete
// removes it from that chat. As Orca's unfocused panes do.
import { createRequire } from 'node:module';

const require = createRequire(new URL('../../../../package.json', import.meta.url));
const { chromium } = require('playwright-core');
import { launchTestBrowser } from './test_browser.mjs';

const A = process.argv[2] ?? 'http://127.0.0.1:8850';
const B = process.argv[3] ?? 'http://127.0.0.1:8851';
const silence = process.argv[4];
// The second Fire door is named after its port (doors.py: `kind@port`), so other ports work too.
const DOOR_B = `fire@${new URL(B).port}`;
// The run's two chats, from e2e_chats.py (fresh per run, or the caller's): FIRE_E2E_CHAT (Codex) and
// FIRE_E2E_SECOND_CHAT (Claude).
const OC = process.env.FIRE_E2E_CHAT;
const CL = process.env.FIRE_E2E_SECOND_CHAT;
if (!OC || !CL) {
  console.log('FAIL needs FIRE_E2E_CHAT and FIRE_E2E_SECOND_CHAT (e2e_chats.py launches fresh ones per run)');
  process.exit(2);
}
const SETTLE_MS = 2500; // a lease change reaching the page, the mic detaching or attaching
const WINDOW_MS = 3000; // then count the mic frames each page sends

const results = [];
const t0 = Date.now();
const ts = () => `${((Date.now() - t0) / 1000).toFixed(1)}s`;
const check = (name, ok, detail = '') => {
  results.push({ name, ok: !!ok });
  console.log(`${ok ? 'PASS' : 'FAIL'} [${ts()}] ${name}${detail ? ` — ${detail}` : ''}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(predicate, timeoutMs, stepMs = 150) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await predicate();
    if (value) return value;
    await sleep(stepMs);
  }
  return null;
}
const api = async (base, path) => (await fetch(`${base}${path}`)).json();

/** The lease as the engine holds it, read on a probe stream (a probe never claims). */
async function lease(base) {
  const controller = new AbortController();
  const response = await fetch(`${base}/api/lease?tab=e2e-probe`, { signal: controller.signal });
  const reader = response.body.getReader();
  let text = '';
  while (!text.includes('\n\n')) {
    const { value, done } = await reader.read();
    if (done) break;
    text += new TextDecoder().decode(value);
  }
  controller.abort();
  return JSON.parse(text.split('\n\n')[0].replace(/^data: /, ''));
}

/** One browser (one window) on one door, with a silent fake mic; records the mic frames it sends. */
async function open(base, label) {
  const args = ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream',
    '--autoplay-policy=no-user-gesture-required', `--use-file-for-fake-audio-capture=${silence}`];
  const browser = await launchTestBrowser(chromium, { headless: true, args });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, permissions: ['microphone'] });
  const page = await context.newPage();
  const s = { label, base, browser, page, errors: [], requests: [], mic: [], sockets: [] };
  page.on('console', (m) => { if (m.type() === 'error') s.errors.push(`${m.text()} @ ${m.location()?.url ?? ''}`); });
  page.on('pageerror', (e) => s.errors.push(`pageerror: ${e.message}`));
  page.on('request', (r) => s.requests.push(r.url()));
  page.on('websocket', (ws) => {
    if (ws.url().includes('voice-id-setup')) return;
    s.sockets.push(ws.url());
    ws.on('framesent', (f) => {
      try {
        if (JSON.parse(f.payload).event === 'media') s.mic.push({ at: Date.now(), url: ws.url() });
      } catch {}
    });
  });
  await page.goto(`${base}/`);
  await page.locator(`[data-session-id="${OC}"]`).first().waitFor();
  return s;
}

async function select(s, chat) {
  await s.page.locator(`[data-session-id="${chat}"]`).first().click();
  await s.page.locator('.floor-conversation').waitFor({ timeout: 8000 });
  const selected = await waitFor(async () => (await api(s.base, '/api/health')).selected === chat, 8000);
  if (!selected) throw new Error(`${s.label}: the door did not select ${chat}`);
  await s.page.locator('.se-control-dock').first().waitFor({ timeout: 8000 }).catch(() => {});
}

const micIn = (s, from, to, url = null) => s.mic.filter((f) => f.at >= from && f.at < to && (!url || f.url.includes(url))).length;

/** Let a lease change settle, then count each page's mic frames over a window. */
async function counts(...pages) {
  await sleep(SETTLE_MS);
  const from = Date.now();
  await sleep(WINDOW_MS);
  return pages.map((s) => micIn(s, from, Date.now()));
}

const visible = (s) => s.page.evaluate(() => document.visibilityState === 'visible');

/** The window becomes the focused one: the hook's trigger (and Fire's own election's). */
async function focusWindow(s) {
  await s.page.bringToFront();
  await s.page.evaluate(() => window.dispatchEvent(new Event('focus')));
}

async function splitWith(s, chat) {
  // The visual gate's flow: drag a chat's row from the panel into the right of the open pane.
  // Bring the row into the panel's view first. The drag is raw mouse moves (no auto-scroll, unlike a
  // click), and where the row sits depends on Orca's whole tree at that moment (Now's length, projects newest first);
  // below the panel's fold the press landed on nothing and no second pane came (the flaky "splitWith" failures).
  const rowLocator = s.page.locator(`[data-session-id="${chat}"]`).first();
  await rowLocator.scrollIntoViewIfNeeded();
  const row = await rowLocator.boundingBox();
  const body = await s.page.locator('[data-tab-group-body-id]').first().boundingBox();
  await s.page.mouse.move(row.x + row.width / 2, row.y + row.height / 2);
  await s.page.mouse.down();
  const tx = body.x + body.width - 20, ty = body.y + body.height / 3;
  for (let i = 1; i <= 20; i++) await s.page.mouse.move(row.x + (tx - row.x) * i / 20, row.y + (ty - row.y) * i / 20);
  await sleep(200);
  await s.page.mouse.up();
  await s.page.waitForFunction(() => document.querySelectorAll('[data-tab-group-id]').length === 2, null, { timeout: 8000 });
}

// ── A11: a chat's state in a pane that isn't selected ─────────────────────
/** A command every test agent must ask before running (browser_e2e.mjs's askingCommand): a write, a fresh name. */
const askingCommand = () =>
  `Run the shell command \`touch /tmp/fire-e2e-approval-${Date.now()}\` once, then say done in one sentence.`;
const LONG_TURN = 'Without using any tools, write the numbers from one to three hundred in words, comma separated.';
const QUEUED_WORDS = 'Then also say goodbye in Dutch.';
const paneOf = (s, chat) => s.page.locator(`[data-tab-group-id]:has([role="tab"][data-tab-id="${chat}"])`);
const tabOf = (s, chat) => s.page.locator(`[role="tab"][data-tab-id="${chat}"]`).first();

/** A chat's working flag as its watch feed (the unselected pane's) has it: the snapshot, the stream's first frame. */
async function watchedWorking(base, chat) {
  const controller = new AbortController();
  const response = await fetch(`${base}/api/chats/${encodeURIComponent(chat)}/watch`, { signal: controller.signal });
  const reader = response.body.getReader();
  let text = '';
  while (!text.includes('\n\n')) {
    const { value, done } = await reader.read();
    if (done) break;
    text += new TextDecoder().decode(value);
  }
  controller.abort();
  return !!JSON.parse(text.split('\n\n')[0].replace(/^data: /, '')).working;
}

/** In door A's focused pane (the Codex chat): a turn that waits on an approval (Orca shows no composer meanwhile). */
async function giveWork(s) {
  const pane = s.page.locator('[data-tab-group-id][data-focused]');
  const textarea = pane.locator('textarea.se-composer-textarea');
  await textarea.fill(askingCommand());
  await textarea.press('Enter');
  const asked = await pane.locator('[data-widget-body="consent-approval"]').waitFor({ timeout: 90000 }).then(() => true, () => false);
  check('A11: the Codex chat waits on an approval', asked);
  return asked;
}

/** What the unselected pane looks like: dimmed as Orca's, no dock of its own, and where its cards sit. */
const looks = (pane) => pane.evaluate((root) => {
  const approval = root.querySelector('[data-widget-body="consent-approval"]');
  const queue = root.querySelector('.fm-queue-region');
  return { opacity: root.style.opacity, docks: root.querySelectorAll('.se-control-dock').length,
    approvalInTranscript: !!approval?.closest('.compact-transcript-content'),
    queueInTranscript: !!queue?.closest('.compact-transcript-content'),
    approvalFirst: !!approval && !!queue && !!(approval.compareDocumentPosition(queue) & Node.DOCUMENT_POSITION_FOLLOWING) };
});

async function unselectedPaneState(s, asked) {
  if (!asked) {
    check('A11: the unselected pane\'s checks ran', false, 'no approval to show (see above)');
    return;
  }
  const pane = paneOf(s, OC);
  const unfocused = async () => (await pane.getAttribute('data-focused')) === null;

  // ── the approval it waits on ──
  const approval = pane.locator('[data-widget-body="consent-approval"]');
  const shown = await approval.waitFor({ timeout: 10000 }).then(() => true, () => false);
  let look = await looks(pane);
  check('A11: the pane that isn\'t selected shows the approval its chat waits on, in its transcript, before the queue',
    (await unfocused()) && shown && look.approvalInTranscript && look.queueInTranscript && look.approvalFirst, JSON.stringify(look));
  check('A11: quieter as Orca makes it: dimmed to 0.95, and no composer of its own (one dock, on the selected pane)',
    look.opacity === '0.95' && look.docks === 0, JSON.stringify(look));
  const answered = s.page.waitForResponse((r) => r.request().method() === 'POST' && r.url().includes(`/api/chats/${OC}/approvals/`), { timeout: 8000 }).catch(() => null);
  const unselected = await unfocused();
  await approval.getByRole('button', { name: /^\s*allow( once)?\s*$/i }).first().click();
  const ans = await answered;
  const resolved = await waitFor(async () => (await s.page.locator('[data-widget-body="consent-approval"]').count()) === 0, 20000, 300);
  check('A11: one click on Allow in the unselected pane answers that chat\'s approval (no /api/consent, the selected chat\'s route)',
    unselected && ans?.status() === 200 && !!resolved && !s.requests.some((u) => u.endsWith('/api/consent')), `${ans?.status()} resolved=${!!resolved}`);

  // ── a queued message: the click focused that pane (Orca's press does too); a long turn there, a message behind it ──
  const onOc = await waitFor(async () => (await api(s.base, '/api/health')).selected === OC, 10000);
  const settled = await waitFor(async () => !(await watchedWorking(s.base, OC)), 90000, 500);
  const focused = s.page.locator('[data-tab-group-id][data-focused]');
  const textarea = focused.locator('textarea.se-composer-textarea');
  await textarea.fill(LONG_TURN);
  await textarea.press('Enter');
  const working = await waitFor(() => watchedWorking(s.base, OC), 20000, 300);
  await textarea.fill(QUEUED_WORDS);
  await textarea.press('Enter');
  const queued = await focused.locator('.fm-queue-card').filter({ hasText: 'goodbye in Dutch' }).first()
    .waitFor({ timeout: 15000 }).then(() => true, () => false);
  check('A11: the Codex chat works with a message queued behind its turn', !!onOc && !!settled && !!working && queued,
    `selected=${!!onOc} idle-before=${!!settled} working=${!!working} queued=${queued}`);
  await tabOf(s, CL).click();
  const back = await waitFor(async () => (await api(s.base, '/api/health')).selected === CL, 10000);
  const card = pane.locator('.fm-queue-card').filter({ hasText: 'goodbye in Dutch' });
  const cardShown = await card.first().waitFor({ timeout: 10000 }).then(() => true, () => false);
  look = await looks(pane);
  check('A11: with the other pane selected, the unselected pane still shows its chat\'s queued card, in its transcript',
    !!back && (await unfocused()) && cardShown && look.queueInTranscript && look.docks === 0, JSON.stringify(look));
  const before = await unfocused();
  const deleted = s.page.waitForResponse((r) => r.request().method() === 'DELETE' && r.url().includes(`/api/chats/${OC}/queue/`), { timeout: 8000 }).catch(() => null);
  await card.getByRole('button', { name: 'Delete' }).click();
  const del = await deleted;
  const gone = await s.page.locator('.fm-queue-card').filter({ hasText: 'goodbye in Dutch' }).first()
    .waitFor({ state: 'detached', timeout: 10000 }).then(() => true, () => false);
  check('A11: one click on Delete in the unselected pane removes that chat\'s queued card', before && del?.status() === 200 && gone,
    `${del?.status()} unselected-before=${before}`);
}

async function finish(s) {
  const foreign = s.requests.filter((u) => !u.startsWith(s.base) && !u.startsWith('data:'));
  check(`${s.label}: no console errors`, s.errors.length === 0, s.errors.slice(0, 3).join(' | '));
  check(`${s.label}: no request leaves its door's origin`, foreign.length === 0, foreign.slice(0, 3).join(', '));
}

let a, b;
try {
  a = await open(A, 'door A');
  b = await open(B, 'door B');
  check('load: nobody holds the lease before a claim, or a page claimed on load', ['fire', DOOR_B, null].includes((await lease(A)).door));

  // ── the focused window ──────────────────────────────────────────────────
  await select(a, OC);
  await a.page.getByRole('button', { name: 'Start conversation' }).click();
  const aDialed = await waitFor(() => a.sockets.find((u) => u.includes(`conversation_id=${OC}`)), 8000);
  check('window: door A dials its voice socket', aDialed);
  await waitFor(async () => (await lease(A)).door === 'fire', 5000);
  check('window: door A holds the lease after its click', (await lease(A)).door === 'fire');
  let [am, bm] = await counts(a, b);
  check('window: door A streams the mic', am > 0, `A x${am}, B x${bm}`);

  await select(b, OC);
  await b.page.getByRole('button', { name: 'Start conversation' }).click();
  await waitFor(() => b.sockets.find((u) => u.includes(`conversation_id=${OC}`)), 8000);
  // A11 starts a spoken reply on this shared chat. Keep B's speech muted so
  // its silent fake mic can measure the handoff without triggering barge-in.
  await b.page.getByRole('button', { name: 'Mute the spoken reply' }).click();
  await waitFor(async () => (await lease(B)).door === DOOR_B, 5000);
  check('window: the lease follows the focused window to door B', (await lease(A)).door === DOOR_B);
  [am, bm] = await counts(a, b);
  check('window: the mic follows it: door B streams, door A is silent', bm > 0 && am === 0, `A x${am}, B x${bm}`);
  check('window: both windows are visible, so the lease (not visibility) moved the mic',
    (await visible(a)) && (await visible(b)));

  await focusWindow(a);
  await waitFor(async () => (await lease(A)).door === 'fire', 5000);
  [am, bm] = await counts(a, b);
  check('window: focusing door A brings the mic back to it', (await lease(B)).door === 'fire' && am > 0 && bm === 0,
    `A x${am}, B x${bm}`);

  // ── A11: the Codex chat asks for approval and holds a queued message, then goes to the pane that isn't selected ──
  const asked = await giveWork(a);

  // ── then the focused pane ───────────────────────────────────────────────
  await splitWith(a, CL);
  await a.page.locator('[data-tab-group-id][data-focused] .se-control-dock').waitFor({ timeout: 8000 }).catch(() => {});
  const paneSelected = await waitFor(async () => (await api(A, '/api/health')).selected === CL, 10000);
  check('pane: door A\'s lane follows the focused pane to the second chat', paneSelected);
  const clDialed = await waitFor(() => a.sockets.find((u) => u.includes(`conversation_id=${CL}`)), 10000);
  check('pane: door A\'s voice socket dials the focused pane\'s chat', clDialed);
  await sleep(SETTLE_MS);
  const from = Date.now();
  await sleep(WINDOW_MS);
  const toPane = micIn(a, from, Date.now(), `conversation_id=${CL}`);
  const toOld = micIn(a, from, Date.now(), `conversation_id=${OC}`);
  const fromB = micIn(b, from, Date.now());
  check('pane: the mic follows the focused pane, still in door A only', toPane > 0 && toOld === 0 && fromB === 0,
    `pane x${toPane}, old pane x${toOld}, B x${fromB}`);
  check('pane: door A still holds the lease', (await lease(A)).door === 'fire');

  // ── A11: the pane that isn't selected shows its chat's state, and its controls act on that chat ──
  await unselectedPaneState(a, asked);

  // ── closing a tab releases ──────────────────────────────────────────────
  await finish(a);
  const closedAt = Date.now();
  await a.page.close(); // the tab closes; its browser goes in the finally
  const passed = await waitFor(async () => (await lease(B)).door === DOOR_B, 5000);
  check('close: closing door A\'s tab releases the lease to door B, still open', passed,
    `${((Date.now() - closedAt) / 1000).toFixed(1)}s after the tab closed`);
  [bm] = await counts(b);
  check('close: door B streams the mic again', bm > 0, `B x${bm}`);
  await finish(b);
} catch (error) {
  check('two doors: the run finished', false, String(error?.stack ?? error).split('\n').slice(0, 3).join(' | '));
} finally {
  // As the main e2e does: leave the page first (it ends the mic and the sockets), then close, bounded.
  for (const s of [a, b]) {
    if (!s) continue;
    if (!s.page.isClosed()) await s.page.goto('about:blank').catch(() => {});
    await s.browser.kill();
  }
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
process.exit(failed.length ? 1 : 0);
