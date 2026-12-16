// A needs-input alert names the question, as Orca 1.4.309's does (test_needs_input.py starts the engine on a fresh
// Codex fixture chat). The fixture asks a question (WAVE2_A_QUESTION); the engine's needs-input event must carry the
// question Orca's status record holds (awaitsBlockingQuestion.text) and the chat's agent; the page's system
// notification, caught by a stand-in for the app's side (window.fireShell), must have Fire's title and Orca's body for
// that question (pendingQuestionNotificationBody, Orca's code in the generated chat.js). Nothing reaches the screen:
// the stand-in only records. The question is cancelled at the end.
import { createRequire } from 'node:module';
import { launchTestBrowser } from './test_browser.mjs';
import { pendingQuestionNotificationBody } from '../../../../packages/orca-chat/src/generated/chat.js';

const require = createRequire(new URL('../../../../package.json', import.meta.url));
const { chromium } = require('playwright-core');
const [base, chat] = process.argv.slice(2);
if (!base || !chat) {
  console.error('usage: node needs_input_e2e.mjs <base> <chat>');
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
const history = async () => (await (await call('GET', '/api/notifications/history')).json()).notices ?? [];

const browser = await launchTestBrowser(chromium, { headless: true });
const errors = [];
try {
  // Alerts even for the chat on screen and the focused window, system only: no sound, no voice.
  const saved = await post('/api/notifications', {
    enabled: true, needsInput: true, system: true, sound: false, voice: false, suppressFocused: false, suppressInView: false,
  });
  check('notification settings saved for the test', saved.system === true && saved.suppressInView === false, JSON.stringify(saved).slice(0, 120));
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page.on('pageerror', (error) => errors.push(error.message));
  await page.addInitScript(() => {
    window.__notified = [];
    window.fireShell = {
      version: 1,
      capabilities: ['notify', 'notify.permission'],
      send: async (message) => {
        if (message.type === 'notify') window.__notified.push({ title: message.title, body: message.body, id: message.id });
        return { delivered: true, permission: 'granted' };
      },
    };
  });
  await page.goto(base);
  await waitFor(async () => (await (await fetch(`${base}/api/surface`)).json()).doors?.fire >= 1, 20000);
  // With no list of allowed chats, the chat is the engine's once Orca's tree has it.
  const inTree = await waitFor(async () => (await (await fetch(`${base}/api/tree`)).text()).includes(chat), 120000, 1000);
  check("the chat is in the engine's tree", inTree);
  let opened = null;
  await waitFor(async () => (opened = await act('chats.open', { chat })).ok !== false, 60000, 1000);
  check('the chat opens', opened.ok !== false, JSON.stringify(opened).slice(0, 160));
  await waitFor(async () => (await liveState()).chats?.[chat]?.working === false, 90000, 500);

  const asked = await post('/api/turn', { text: 'WAVE2_A_QUESTION: ask how the notes should go.', sessionId: chat });
  check('the chat is asked to put a question', asked.ok !== false, JSON.stringify(asked).slice(0, 160));
  const event = await waitFor(async () => (await history()).find((notice) => notice.kind === 'needsInput' && notice.chat === chat), 60000, 500);
  check("the engine's needs-input event arrives", !!event, JSON.stringify(event ?? {}).slice(0, 200));
  check('it carries the question Orca holds for the chat', typeof event?.question === 'string' && event.question.includes('How should the notes be delivered?'),
    event?.question);
  check("and the chat's agent", event?.agent === 'codex', event?.agent);

  const shown = await waitFor(() => page.evaluate((id) => window.__notified.find((n) => n.id === id), event?.id), 20000, 250);
  const want = pendingQuestionNotificationBody(event?.question, event?.agent);
  check("the page's notification body is Orca's for that question", !!shown && shown.body === want && !!want,
    JSON.stringify({ shown: shown?.body, want }));
  check("its title is Fire's own line", shown?.title === 'An agent needs your input.', shown?.title);
} finally {
  await post('/api/cancel', { conversationId: chat, turnId: '' }).catch(() => null);
  await browser.close();
}
check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 300));
const failed = results.filter((result) => !result.ok);
console.log(`${results.length - failed.length}/${results.length} checks passed`);
process.exit(failed.length ? 1 : 0);
