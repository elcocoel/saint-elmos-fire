// Orca 1.4.309's switching line on the real page (test_account_switch.py starts the engine on a fresh Codex fixture
// chat). The fixture's turn ends on Codex's usage limit (WAVE2_USAGE_LIMIT): the page draws its Failed bar and its limit
// row, as before. A scratch Orca has no saved account to move the chat to, so the status Orca sends while another
// account may take the turn over is stood in on the page's stream socket (/api/streams): the chat's last real status
// record, held as heldStatusSummaries holds it (working, no outcome, `usageLimitSwitch` naming the turn). Every other
// frame passes through untouched. The page must then draw Orca's switching line (its words from Orca's code in the
// generated chat.js, the limit and its reset on hover) and neither the turn's bar nor its limit row; a hold naming
// another turn draws nothing; and once the hold ends the turn reads as before.
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { launchTestBrowser } from './test_browser.mjs';
import { switchingAccountsLabel } from '../../../../packages/orca-chat/src/generated/chat.js';

const require = createRequire(new URL('../../../../package.json', import.meta.url));
const { chromium } = require('playwright-core');
const [base, chat, shots] = process.argv.slice(2);
if (!base || !chat) {
  console.error('usage: node account_switch_e2e.mjs <base> <chat> [screenshot dir]');
  process.exit(2);
}
const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok: !!ok });
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`);
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function waitFor(predicate, timeoutMs, stepMs = 250) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const value = await predicate();
    if (value || Date.now() > end) return value;
    await sleep(stepMs);
  }
}
const call = (method, path, body) => fetch(`${base}${path}`, {
  method, headers: { 'Content-Type': 'application/json', Origin: base }, ...(body ? { body: JSON.stringify(body) } : {}),
});
const post = (path, body) => call('POST', path, body).then((response) => response.json());
const act = (action, args = {}) => post('/api/surface', { operation: 'invoke', action, arguments: args });
const liveState = () => fetch(`${base}/api/orca/live/state`).then((response) => response.json());

// The page's stream socket, passed through. What it learns: the Orca live stream's id, the chat's last status record
// and its latest turn. `hold` set: the chat's status records go down held.
const seen = { liveId: null, record: null, latestTurn: null };
let hold = null;
let pageSide = null;
const heldRecord = (record, turnItemId) => ({ ...record, status: 'working', turnOutcome: undefined, usageLimitSwitch: { turnItemId } });
function rewrite(text) {
  let envelope;
  try { envelope = JSON.parse(text); } catch { return text; }
  if (envelope?.type !== 'message' || envelope.id !== seen.liveId || typeof envelope.data !== 'string') return text;
  let frame;
  try { frame = JSON.parse(envelope.data); } catch { return text; }
  if (frame?.sessionId === chat && frame.latestTurn?.itemId) seen.latestTurn = frame.latestTurn.itemId;
  const records = frame?.type === 'status' ? frame.sessions : frame?.type === 'state' ? frame.status : null;
  const record = records?.[chat];
  if (!record) return text;
  const { usageLimitSwitch: _ignored, ...plain } = record;
  seen.record = plain;
  if (!hold) return text;
  records[chat] = heldRecord(plain, hold);
  return JSON.stringify({ ...envelope, data: JSON.stringify(frame) });
}
/** Orca's held status for the chat, now (Orca sends one when the hold starts or ends). */
function sendStatus(record) {
  pageSide.send(JSON.stringify({ id: seen.liveId, type: 'message',
    data: JSON.stringify({ type: 'status', replace: false, sessions: { [chat]: record } }) }));
}

const browser = await launchTestBrowser(chromium, { headless: true });
const errors = [];
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page.on('pageerror', (error) => errors.push(error.message));
  await page.routeWebSocket(/\/api\/streams(?:\?|$)/, (ws) => {
    pageSide = ws;
    const server = ws.connectToServer();
    ws.onMessage((message) => {
      try {
        const up = JSON.parse(String(message));
        if (up?.op === 'open' && typeof up.url === 'string' && up.url.startsWith('/api/orca/live?')) seen.liveId = up.id;
      } catch { /* not ours */ }
      server.send(message);
    });
    server.onMessage((message) => ws.send(typeof message === 'string' ? rewrite(message) : message));
  });
  await page.goto(base);
  await waitFor(async () => (await (await fetch(`${base}/api/surface`)).json()).doors?.fire >= 1, 20000);
  let opened = null;
  await waitFor(async () => (opened = await act('chats.open', { chat })).ok !== false, 60000, 1000);
  check('the chat opens', opened.ok !== false, JSON.stringify(opened).slice(0, 160));
  await waitFor(async () => (await liveState()).chats?.[chat]?.working === false, 90000, 500);

  const sent = await post('/api/turn', { text: 'WAVE2_USAGE_LIMIT: hit the usage limit.', sessionId: chat });
  check('the chat is sent a turn that hits the usage limit', sent.ok !== false, JSON.stringify(sent).slice(0, 160));
  const viewport = page.locator('.fm-transcript-viewport').first();
  const failedBar = viewport.locator('.fm-turn-bar[data-verdict="failedAfter"]');
  // Fire's own words for the row (native-chat-notice.ts usageLimitSentence: the window it names, Fire's agent name).
  const limitRow = viewport.getByText(/hit its (?:\w+ )?limit\. It resets at/);
  const line = viewport.locator('[data-native-chat-turn-activity] .fm-notice-divider-label[data-running]');
  const drawn = await waitFor(async () => (await failedBar.count()) > 0 && (await limitRow.count()) > 0, 90000, 500);
  check('the turn ends on the limit: its Failed bar and its limit row', drawn,
    JSON.stringify({ bars: await failedBar.count(), rows: await limitRow.count() }));
  check('no switching line without a hold', (await line.count()) === 0);
  await waitFor(() => seen.liveId && seen.record && seen.latestTurn, 20000);
  check("the page's live stream carries the chat's status and latest turn", !!(seen.record && seen.latestTurn),
    JSON.stringify({ stream: seen.liveId, turn: seen.latestTurn, keys: Object.keys(seen.record ?? {}) }));
  check("Orca's real record names no switch (no saved accounts here)", seen.record && !('usageLimitSwitch' in seen.record));

  // A hold naming another turn: nothing changes on the page.
  hold = `${seen.latestTurn}-other`;
  sendStatus(heldRecord(seen.record, hold));
  await sleep(1500);
  check('a hold on another turn draws no line', (await line.count()) === 0);
  check('and keeps the bar and the row', (await failedBar.count()) > 0 && (await limitRow.count()) > 0);

  // Orca holds this turn: the line in its place.
  hold = seen.latestTurn;
  sendStatus(heldRecord(seen.record, hold));
  const shown = await waitFor(async () => (await line.count()) === 1, 10000);
  const words = shown ? await line.textContent() : null;
  check("the switching line, in Orca's words", shown && words === switchingAccountsLabel('codex'), words);
  const title = shown ? await line.getAttribute('title') : null;
  check('the limit and its reset behind it', /^Codex hit its usage limit\. It resets at .+\.$/.test(title ?? ''), title);
  check('the held turn draws no Failed bar', (await failedBar.count()) === 0);
  check('nor its limit row', (await limitRow.count()) === 0);
  // Orca's usage-limit card steps aside while held; Fire's continue row is that card's line.
  const recovery = viewport.getByText(/^Orca will continue at /);
  check("nor the limit's continue row", (await recovery.count()) === 0);
  if (shots) {
    mkdirSync(shots, { recursive: true });
    await page.screenshot({ path: `${shots}/held.png` });
  }

  // The hold ends (Orca's next record has no switch): the turn as before.
  hold = null;
  sendStatus(seen.record);
  const back = await waitFor(async () => (await line.count()) === 0 && (await failedBar.count()) > 0 && (await limitRow.count()) > 0, 10000);
  check('once the hold ends, the line goes and the bar and row are back', back);
  check('and the continue row, when Orca offers one', !seen.record?.usageLimitContinue || (await recovery.count()) === 1);
  if (shots) await page.screenshot({ path: `${shots}/released.png` });
} finally {
  await browser.close();
}
check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 300));
const failed = results.filter((result) => !result.ok);
console.log(`${results.length - failed.length}/${results.length} checks passed`);
process.exit(failed.length ? 1 : 0);
