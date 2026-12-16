// A running command's row on the real page, as Orca 1.4.309 draws it (test_command_dot.py starts the engine on a fresh
// Codex fixture chat): the fixture's WAVE2_A_TASKS turn leaves two background commands running ("Index notes",
// "Summarize notes"). Each command row in the transcript holds a still dot in the working colour, never a spinner
// (NativeChatBackgroundTaskRun: isWorkingCommand), and nothing in it animates.
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { launchTestBrowser } from './test_browser.mjs';

const require = createRequire(new URL('../../../../package.json', import.meta.url));
const { chromium } = require('playwright-core');
const [base, chat, shots] = process.argv.slice(2);
if (!base || !chat) {
  console.error('usage: node command_dot_e2e.mjs <base> <chat> [screenshot dir]');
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

const browser = await launchTestBrowser(chromium, { headless: true });
const errors = [];
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(base);
  await waitFor(async () => (await (await fetch(`${base}/api/surface`)).json()).doors?.fire >= 1, 20000);
  let opened = null;
  await waitFor(async () => (opened = await act('chats.open', { chat })).ok !== false, 60000, 1000);
  check('the chat opens', opened.ok !== false, JSON.stringify(opened).slice(0, 160));
  await waitFor(async () => (await liveState()).chats?.[chat]?.working === false, 90000, 500);
  const sent = await post('/api/turn', { text: 'WAVE2_A_TASKS', sessionId: chat });
  check('the chat starts two background commands', sent.ok !== false, JSON.stringify(sent).slice(0, 160));

  const viewport = page.locator('.fm-transcript-viewport').first();
  const working = viewport.locator('.fm-notice-task[data-state="working"]');
  const drawn = await waitFor(async () => (await working.count()) >= 2, 60000, 500);
  const labels = await working.locator('.fm-notice-task-label').allTextContents();
  check('the transcript draws the running commands', drawn, JSON.stringify(labels));
  for (let index = 0; index < (await working.count()); index += 1) {
    const row = working.nth(index);
    const label = labels[index];
    check(`${label}: a still dot`, (await row.locator('.fm-notice-state .fm-notice-state-dot').count()) === 1);
    check(`${label}: no spinner`, (await row.locator('.fm-notice-state-spin').count()) === 0);
    const look = await row.locator('.fm-notice-state-dot').evaluate((dot) => {
      const style = getComputedStyle(dot);
      const mark = getComputedStyle(dot.parentElement);
      return { background: style.backgroundColor, color: mark.color, animation: style.animationName, width: dot.getBoundingClientRect().width };
    });
    check(`${label}: the working colour, still`, look.background === look.color && look.animation === 'none' && look.width > 0, JSON.stringify(look));
  }
  if (shots) {
    mkdirSync(shots, { recursive: true });
    await page.screenshot({ path: `${shots}/command-dot.png` });
  }
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 300));
} finally {
  await browser.close();
}
const failed = results.filter((result) => !result.ok);
console.log(`${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
