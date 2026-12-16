// `/plan <prompt>` on the real page, as Orca 1.4.309's composer does it (test_plan_prompt.py starts the engine on a fresh
// Codex fixture chat): typed in Fire's composer, it sets the chat's interaction mode to Plan through Orca first, then
// sends the prompt alone (never the `/plan` word); `/plan` and `/default` alone set the mode and send nothing.
// The mode is read back from the engine's options route (Orca's agentSession.options), the words from the transcript.
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { launchTestBrowser } from './test_browser.mjs';

const require = createRequire(new URL('../../../../package.json', import.meta.url));
const { chromium } = require('playwright-core');
const [base, chat, shots] = process.argv.slice(2);
if (!base || !chat) {
  console.error('usage: node plan_prompt_e2e.mjs <base> <chat> [screenshot dir]');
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
const options = () => fetch(`${base}/api/chats/${encodeURIComponent(chat)}/options`).then((response) => response.json());

const PROMPT = 'PLAN_PROMPT_E2E why is the sky blue?';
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
  const before = await waitFor(async () => { const o = await options(); return o?.planSupported !== undefined && o; }, 30000, 500);
  check('the chat offers Plan mode', before?.planSupported === true, JSON.stringify({ planSupported: before?.planSupported, mode: before?.interactionMode }));
  check('it starts in Build mode', before?.interactionMode !== 'plan', String(before?.interactionMode));

  const viewport = page.locator('.fm-transcript-viewport').first();
  const textarea = page.locator('textarea.se-composer-textarea').first();
  await textarea.fill(`/plan ${PROMPT}`);
  await textarea.press('Enter');
  const planned = await waitFor(async () => (await options())?.interactionMode === 'plan', 20000, 500);
  check('/plan <prompt> sets the mode to Plan', planned);
  const sent = await waitFor(async () => (await viewport.getByText(PROMPT, { exact: true }).count()) > 0, 30000, 500);
  check('then sends the prompt', sent);
  check('without the /plan word', (await viewport.getByText(`/plan ${PROMPT}`).count()) === 0);
  check('and the composer is empty', (await textarea.inputValue()) === '', await textarea.inputValue());
  await waitFor(async () => (await liveState()).chats?.[chat]?.working === false, 90000, 500);
  if (shots) {
    mkdirSync(shots, { recursive: true });
    await page.screenshot({ path: `${shots}/plan-prompt.png` });
  }

  // The exact commands: the mode only, no message.
  const messages = async () => viewport.getByText(/^\/(plan|default)$/).count();
  await textarea.fill('/default');
  await textarea.press('Enter');
  const built = await waitFor(async () => (await options())?.interactionMode === 'default', 20000, 500);
  check('/default alone sets Build mode (Codex)', built);
  await textarea.fill('/plan');
  await textarea.press('Enter');
  const replanned = await waitFor(async () => (await options())?.interactionMode === 'plan', 20000, 500);
  check('/plan alone sets Plan mode', replanned);
  await sleep(1500);
  check('neither sends a message', (await messages()) === 0);
  check('the chat did not start a turn for them', (await liveState()).chats?.[chat]?.working === false);
  // Leave the chat as it was found.
  await textarea.fill('/default');
  await textarea.press('Enter');
  await waitFor(async () => (await options())?.interactionMode === 'default', 20000, 500);
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 300));
} finally {
  await browser.close();
}
const failed = results.filter((result) => !result.ok);
console.log(`${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
