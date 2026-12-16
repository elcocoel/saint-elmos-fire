// The noise-row e2e: a one-word utterance (mostly background noise) is not sent, and is not lost either.
// The fake mic says one word ("Yeah.") after a few seconds of silence, on a loop. The engine shows its partial as a
// spoken row, holds the utterance back (one word), and says so: its final keeps the word and its outcome is Not sent
// ("One word", held). The row stays, marked Not sent, never drawn as a sent message, with two round icon buttons, Send
// and Discard, and no reason (at the live edge; left alone it goes in front of the next message;
// voice_input_one_word_e2e.mjs, voice_input_unsent_e2e.mjs). Send refused: it stays Not sent and says why, the same two
// buttons (the route answers 502 here, so nothing reaches the chat); Discard takes the row away, nothing left behind.
// Anything that doesn't go out never disappears silently.
//   node noise_row_e2e.mjs <door base> <noise.wav> <chat> [shots dir]
// Nothing is sent into the chat (the pytest checks the engine log).
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

const require = createRequire(new URL('../../../../package.json', import.meta.url));
const { chromium } = require('playwright-core');
import { launchTestBrowser } from './test_browser.mjs';

const BASE = process.argv[2] ?? 'http://127.0.0.1:8853';
const clip = process.argv[3];
// The chat: argv[4], else the run's second chat from e2e_chats.py (FIRE_E2E_SECOND_CHAT).
const CHAT = process.argv[4] || process.env.FIRE_E2E_SECOND_CHAT;
const SHOTS = process.argv[5] || process.env.FIRE_SHOTS_DIR || '';
if (!CHAT) {
  console.log('FAIL needs a chat: argv[4] or FIRE_E2E_SECOND_CHAT (e2e_chats.py launches fresh ones per run)');
  process.exit(2);
}
const WORD = /\byeah\b/i;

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
    const value = await predicate();
    if (value) return value;
    await sleep(stepMs);
  }
  return null;
}
const api = async (path) => (await fetch(`${BASE}${path}`)).json();

const args = ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream',
  '--autoplay-policy=no-user-gesture-required', `--use-file-for-fake-audio-capture=${clip}`];
const browser = await launchTestBrowser(chromium, { headless: true, args });
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 },
  permissions: ['microphone', 'clipboard-read', 'clipboard-write'] });
const page = await context.newPage();
const errors = [];
const received = [];
const outcomes = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push(`${m.text()} @ ${m.location()?.url ?? ''}`); });
page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
page.on('websocket', (ws) => {
  if (ws.url().includes('voice-id-setup')) return;
  ws.on('framereceived', (f) => {
    try {
      const data = JSON.parse(f.payload);
      if (data.event === 'text' && data.role === 'user') received.push({ at: Date.now(), data });
      if (data.event === 'utterance') outcomes.push(data);
    } catch {}
  });
});
const shot = async (name) => {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: join(SHOTS, `${name}.png`) });
  console.log(`shot ${join(SHOTS, `${name}.png`)}`);
};
/** How often the word shows in the conversation pane (the chat's history may hold it already). */
const shown = () => page.evaluate((source) => {
  const word = new RegExp(source, 'i');
  return [...document.querySelectorAll('.floor-conversation [data-rail-item]')]
    .filter((row) => word.test(row.innerText)).length;
}, WORD.source);

try {
  await page.goto(`${BASE}/`);
  await page.locator(`[data-session-id="${CHAT}"]`).first().click();
  check('load: the door selects the chat', await waitFor(async () => (await api('/api/health')).selected === CHAT, 8000));
  await page.locator('.se-control-dock').first().waitFor({ timeout: 8000 });
  await sleep(1500); // the history settles on screen
  const before = await shown();
  await page.getByRole('button', { name: 'Start conversation', exact: true }).click();

  const partial = await waitFor(() => received.find((f) => f.data.partial === true && WORD.test(f.data.text ?? '')), 30000);
  check('heard: the engine sends the word as a partial', partial, JSON.stringify(partial?.data.text));
  const key = partial?.data.correlationKey;
  const ended = await waitFor(() => received.find((f) => f.data.correlationKey === key && f.data.complete === true), 10000);
  check('held back: its final keeps the word', ended && WORD.test(ended.data.text ?? ''), JSON.stringify(ended?.data));
  const outcome = await waitFor(() => outcomes.find((f) => f.correlationKey === key), 5000);
  check('held back: the engine says Not sent, one word, held', outcome?.outcome === 'unsent' && outcome.reason === 'One word'
    && outcome.held === true, JSON.stringify(outcome));
  // The row stays, Not sent, with why and its two actions; never drawn as sent.
  const row = page.locator('.floor-conversation [data-heard="unsent"]', { hasText: 'Yeah' }).first();
  const rowsNow = () => page.evaluate(() => [...document.querySelectorAll('.floor-conversation [data-rail-item]')]
    .map((r) => `${r.getAttribute('data-rail-item')}:${r.getAttribute('data-heard')}:${r.innerText.replace(/\s+/g, ' ')}`));
  check('stays: the row is marked Not sent', await row.waitFor({ timeout: 3000 }).then(() => true, () => false),
    JSON.stringify(await rowsNow()));
  const status = await row.locator('[data-row-status]').innerText({ timeout: 3000 }).catch(() => '');
  check('stays: its eyebrow says not sent', /not sent/i.test(status), status);
  check('stays: no reason under it', (await row.locator('.fm-heard-reason').count()) === 0);
  const labels = () => row.locator('.fm-heard-unsent button').evaluateAll((buttons) => buttons.map((b) => b.getAttribute('aria-label'))).catch(() => []);
  const actions = await labels();
  check('stays: two round buttons, Send and Discard', JSON.stringify(actions) === JSON.stringify(['Send', 'Discard']), JSON.stringify(actions));
  check('stays: the word shows once more than before', (await shown()) === before + 1, `before x${before}, after x${await shown()}`);
  await shot('4-not-sent-one-word');
  // Mute the mic so the loop says nothing more.
  await page.getByRole('button', { name: 'Listening — tap to mute', exact: true }).click().catch(() => {});
  await sleep(500);
  check('no console errors', errors.length === 0, errors.slice(0, 3).join(' | '));
  // Send, refused: a refused send's row, as any (the route answers 502 here: nothing reaches the chat).
  await page.route('**/api/turn', (route) => route.fulfill({ status: 502, contentType: 'application/json',
    body: JSON.stringify({ ok: false, error: 'Orca is not reachable (runtime socket).' }) }));
  await row.getByRole('button', { name: 'Send', exact: true }).click();
  const refused = await waitFor(async () => (await row.locator('.fm-heard-reason').innerText().catch(() => '')) === 'Orca is not reachable (runtime socket).', 5000);
  check('Send refused: the row stays Not sent and says why', refused);
  const after = await labels();
  check('Send refused: the same two buttons', JSON.stringify(after) === JSON.stringify(['Send', 'Discard']), JSON.stringify(after));
  await shot('5-not-sent-send-refused');
  await row.getByRole('button', { name: 'Discard', exact: true }).click();
  check('Discard: the row is gone, nothing behind', await waitFor(async () => (await shown()) === before, 3000), `x${await shown()}`);
} catch (error) {
  check('noise row: the run finished', false, String(error?.stack ?? error).split('\n').slice(0, 3).join(' | '));
} finally {
  await page.goto('about:blank').catch(() => {});
  await browser.kill();
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
process.exit(failed.length ? 1 : 0);
