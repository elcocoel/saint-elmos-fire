// A queued automation run on the real page, as Orca 1.4.309's desktop card draws it (test_automation_run.py starts the
// engine on a fresh Codex fixture chat). The fixture's WAVE2_A_QUESTION turn holds the chat at a question; a message
// sent meanwhile waits as Orca's real queued card, which reads as its words and offers Edit. Orca refuses bots.create
// to an agent's RPC caller (Fire's engine), so no real run can be made here: the record Orca writes on a run's message
// (bot-run-message-body.ts: origin 'automation-run', automationRun) is stood in on that card's queue frames on the
// page's stream socket; every other field stays Orca's. The card must then read as its automation's name and offer no
// Edit (Orca: notEditable), and go back to the words with Edit once the record is gone.
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { launchTestBrowser } from './test_browser.mjs';

const require = createRequire(new URL('../../../../package.json', import.meta.url));
const { chromium } = require('playwright-core');
const [base, chat, shots] = process.argv.slice(2);
if (!base || !chat) {
  console.error('usage: node automation_run_e2e.mjs <base> <chat> [screenshot dir]');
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
const post = (path, body) => fetch(`${base}${path}`, {
  method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base }, body: JSON.stringify(body),
}).then((response) => response.json());
const act = (action, args = {}) => post('/api/surface', { operation: 'invoke', action, arguments: args });
const liveState = () => fetch(`${base}/api/orca/live/state`).then((response) => response.json());

const WORDS = 'AUTOMATION_RUN_E2E Sum up the day.';
const NAME = 'Daily summary';
// What Orca records on a run's message (automation-run-message.ts AutomationRunMessage), as the host writes it.
const RUN = { runId: 'run-e2e-1', automation: { id: 'auto-e2e-1', name: NAME }, trigger: 'manual', instructionsLength: WORDS.length };
let standIn = false;
const seen = { queued: 0 };
function asRun(message) {
  if (!message?.body || !(message.body.blocks ?? []).some((block) => block.text === WORDS)) return message;
  return { ...message, body: { ...message.body, origin: 'automation-run', automationRun: RUN } };
}
function rewriteFrame(frame) {
  let touched = false;
  const swap = (holder) => {
    if (!Array.isArray(holder?.queuedMessages)) return;
    seen.queued = Math.max(seen.queued, holder.queuedMessages.length);
    if (!standIn) return;
    holder.queuedMessages = holder.queuedMessages.map(asRun);
    touched = true;
  };
  swap(frame);
  swap(frame?.queue);
  return touched;
}
const frames = [];
function rewrite(text) {
  let envelope;
  try { envelope = JSON.parse(text); } catch { return text; }
  if (envelope?.type !== 'message' || typeof envelope.data !== 'string') return text;
  let frame;
  try { frame = JSON.parse(envelope.data); } catch { return text; }
  if (frame && typeof frame === 'object' && (Array.isArray(frame.queuedMessages) || Array.isArray(frame.queue?.queuedMessages))) {
    frames.push({ id: envelope.id, frame: JSON.parse(envelope.data) });
  }
  if (!rewriteFrame(frame)) return text;
  return JSON.stringify({ ...envelope, data: JSON.stringify(frame) });
}
let pageSide = null;
/** Orca's last queue frame on each stream again (the events lane's chat_queue, the live lane's chat frame), as the
 *  streams would carry their next publication. */
function resend() {
  const latest = new Map(frames.map((entry) => [entry.id, entry]));
  for (const { id, frame: original } of latest.values()) {
    const frame = JSON.parse(JSON.stringify(original));
    rewriteFrame(frame);
    pageSide.send(JSON.stringify({ id, type: 'message', data: JSON.stringify(frame) }));
  }
  return latest.size > 0;
}

const browser = await launchTestBrowser(chromium, { headless: true });
const errors = [];
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page.on('pageerror', (error) => errors.push(error.message));
  await page.routeWebSocket(/\/api\/streams(?:\?|$)/, (ws) => {
    pageSide = ws;
    const server = ws.connectToServer();
    ws.onMessage((message) => server.send(message));
    server.onMessage((message) => ws.send(typeof message === 'string' ? rewrite(message) : message));
  });
  await page.goto(base);
  await waitFor(async () => (await (await fetch(`${base}/api/surface`)).json()).doors?.fire >= 1, 20000);
  let opened = null;
  await waitFor(async () => (opened = await act('chats.open', { chat })).ok !== false, 60000, 1000);
  check('the chat opens', opened.ok !== false, JSON.stringify(opened).slice(0, 160));
  await waitFor(async () => (await liveState()).chats?.[chat]?.working === false, 90000, 500);

  const asked = await post('/api/turn', { text: 'WAVE2_A_QUESTION: ask before going on.', sessionId: chat });
  check('a turn holds the chat at a question', asked.ok !== false, JSON.stringify(asked).slice(0, 160));
  await waitFor(async () => (await liveState()).chats?.[chat]?.working === true, 30000, 250);
  // Sent while the turn waits at its question: Orca keeps it as a waiting card (a steer the held turn can't take in).
  const queued = await post('/api/turn', { text: WORDS, sessionId: chat });
  check('a message is sent while the turn waits', queued.ok !== false, JSON.stringify(queued).slice(0, 200));
  check('Orca holds it as a queued message', await waitFor(() => seen.queued >= 1, 20000), `${seen.queued}`);

  const card = page.locator('.fm-queue-card').filter({ has: page.locator('.fm-queue-card-line') });
  const line = card.locator('.fm-queue-card-line');
  const more = card.locator('button[aria-label="More actions"]');
  const plain = await waitFor(async () => (await line.count()) === 1 && (await line.textContent()) === WORDS, 30000, 250);
  check("Orca's real card reads as its words", plain, await line.allTextContents().then((t) => JSON.stringify(t)));
  check('and offers Edit', (await more.count()) === 1);

  standIn = true;
  check("the card's queue frame is on the page's stream", resend(), `${frames.length} frames, ${seen.queued} queued`);
  const asRunShown = await waitFor(async () => (await line.textContent()) === NAME, 10000, 250);
  check("an automation's run reads as its automation", asRunShown, await line.textContent());
  check('and offers no Edit', (await more.count()) === 0);
  check('it keeps Delete', (await card.locator('button[aria-label="Delete"]').count()) === 1);
  if (shots) {
    mkdirSync(shots, { recursive: true });
    await page.screenshot({ path: `${shots}/automation-run.png` });
  }

  standIn = false;
  resend();
  const back = await waitFor(async () => (await line.textContent()) === WORDS && (await more.count()) === 1, 10000, 250);
  check('without the record, the words and Edit again', back);
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 300));
} finally {
  await browser.close();
}
const failed = results.filter((result) => !result.ok);
console.log(`${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
