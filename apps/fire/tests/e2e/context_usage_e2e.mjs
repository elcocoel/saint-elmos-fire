// The composer's context readout on the real page, as Orca 1.4.309 draws its ring and card (test_context_usage.py starts
// the engine on a fresh Codex fixture chat). After a reply, the facts Orca sent are read back from the engine: the host's
// answer (the options route's contextUsage, Orca's agentSession.options) and the latest turn's facts (the live state's
// contextFacts). Orca's own selector and words run on them here, from the lifted bundle (packages/orca-chat), and the
// page's wheel label and card head must say the same; an estimate carries Orca's note.
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { launchTestBrowser } from './test_browser.mjs';

const require = createRequire(new URL('../../../../package.json', import.meta.url));
const { chromium } = require('playwright-core');
const { chatContextUsage, contextUsageWords, CONTEXT_USAGE_COPY } = await import(
  new URL('../../../../packages/orca-chat/src/generated/chat.js', import.meta.url).href);
const [base, chat, shots] = process.argv.slice(2);
if (!base || !chat) {
  console.error('usage: node context_usage_e2e.mjs <base> <chat> [screenshot dir]');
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

const PROMPT = 'CONTEXT_USAGE_E2E say something short';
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

  const viewport = page.locator('.fm-transcript-viewport').first();
  const textarea = page.locator('textarea.se-composer-textarea').first();
  await textarea.fill(PROMPT);
  await textarea.press('Enter');
  await waitFor(async () => (await viewport.getByText(PROMPT, { exact: true }).count()) > 0, 30000, 500);
  await sleep(1000);
  await waitFor(async () => (await liveState()).chats?.[chat]?.working === false, 90000, 500);

  // The facts Orca sent, through the engine untouched.
  const facts = await waitFor(async () => (await liveState()).chats?.[chat]?.contextFacts, 20000, 500);
  const host = (await options())?.contextUsage ?? null;
  check('the engine passes Orca\'s facts', facts || host, JSON.stringify({ facts, host }).slice(0, 400));
  const usage = chatContextUsage(host, facts ?? null);
  check('Orca\'s selector reads a context', usage, JSON.stringify(usage));
  if (usage) {
    const words = contextUsageWords(usage);
    const wheel = page.locator('button.fm-context-wheel').first();
    const label = await waitFor(async () => {
      const value = (await wheel.count()) ? await wheel.getAttribute('aria-label') : null;
      return value === words.label && value;
    }, 20000, 500);
    check('the wheel says Orca\'s label', label === words.label, `${await wheel.getAttribute('aria-label').catch(() => null)} vs ${words.label}`);
    check('the estimate mark follows Orca', (await wheel.getAttribute('data-estimated')) === (usage.estimated ? 'true' : null));
    await wheel.click();
    const card = page.locator('.fm-context-card').first();
    await waitFor(async () => (await card.count()) > 0, 5000);
    const head = await card.locator('.fm-context-card-count').textContent().catch(() => null);
    check('the card head is Orca\'s', head === words.head, `${head} vs ${words.head}`);
    const note = await card.getByText(CONTEXT_USAGE_COPY.estimated, { exact: true }).count();
    check('the estimate note is Orca\'s', note === (usage.estimated ? 1 : 0), `${note} for estimated=${usage.estimated}`);
    const deferred = usage.rows.filter((row) => row.deferred).length;
    check('the deferred section follows Orca', (await card.locator('.fm-context-card-deferred').count()) === (deferred ? 1 : 0), String(deferred));
    if (shots) {
      mkdirSync(shots, { recursive: true });
      await page.screenshot({ path: `${shots}/context-usage.png` });
    }
    await page.keyboard.press('Escape');
  }
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 300));
} finally {
  await browser.close();
}
const failed = results.filter((result) => !result.ok);
console.log(`${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
