// The one-word e2e: a one-word reply held back waits, Not sent, with Send and Discard (round icon
// buttons, at the live edge). Left alone it goes in front of the next message in its chat; pressed, it goes alone.
// (A typed message takes it in front too: voice_input_unsent_e2e.mjs.)
//   join: the first chat. The fake mic says "Yeah.", then (a long pause) "Let's do the lists." The word waits: Not sent,
//         no reason, Send and Discard. The spoken sentence goes out as one message, "Yeah, let's do the lists.", and
//         the waiting row leaves in the same moment: "Yeah" shows exactly once in every committed state of the
//         transcript (no flash, no double).
//   send: the same chat (no suite sends the second chat a turn). The fake mic says "Yeah.", then (a pause) "Tell me a
//         short joke." Send on the waiting row sends "Yeah." alone, naming it; the row settles as Orca's message; the
//         next spoken message carries nothing.
//   node voice_input_one_word_e2e.mjs <door base> <join.wav> <send.wav> [shots dir]
// The fake mic plays a WAV into Chrome's fake capture device (no sound is played); Chrome is headless and muted.
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

const require = createRequire(new URL('../../../../package.json', import.meta.url));
const { chromium } = require('playwright-core');
import { launchTestBrowser } from './test_browser.mjs';

const BASE = process.argv[2] ?? 'http://127.0.0.1:8854';
const JOIN_CLIP = process.argv[3];
const SEND_CLIP = process.argv[4];
const SHOTS = process.argv[5] || process.env.FIRE_SHOTS_DIR || '';
const MAIN = process.env.FIRE_E2E_CHAT;
if (!MAIN || !JOIN_CLIP || !SEND_CLIP) {
  console.log('FAIL needs <join.wav> <send.wav> and FIRE_E2E_CHAT (e2e_chats.py launches a fresh one per run)');
  process.exit(2);
}
const WORD = /^\s*yeah\.?\s*$/i;
const JOINED = /^yeah, let'?s do the lists\.?$/i;
const JOKE = /tell me a short joke/i;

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
const health = async () => (await fetch(`${BASE}/api/health`)).json();
/** One headless browser with the fake mic playing `clip`, on `chat`; its frames, requests and errors recorded. */
async function open(clip, chat) {
  const args = ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream',
    '--autoplay-policy=no-user-gesture-required', `--use-file-for-fake-audio-capture=${clip}`];
  const browser = await launchTestBrowser(chromium, { headless: true, args });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, permissions: ['microphone'] });
  const page = await context.newPage();
  const run = { browser, page, errors: [], frames: [], turns: [] };
  page.on('console', (m) => { if (m.type() === 'error') run.errors.push(`${m.text()} @ ${m.location()?.url ?? ''}`); });
  page.on('pageerror', (e) => run.errors.push(`pageerror: ${e.message}`));
  page.on('request', (request) => {
    if (request.url().endsWith('/api/turn') && request.method() === 'POST') {
      try { run.turns.push(JSON.parse(request.postData() ?? '{}')); } catch {}
    }
  });
  page.on('websocket', (ws) => {
    if (!ws.url().includes('/api/ws') || ws.url().includes('voice-id-setup')) return;
    ws.on('framereceived', (f) => {
      try { run.frames.push({ at: Date.now(), data: JSON.parse(f.payload) }); } catch {}
    });
  });
  await page.goto(`${BASE}/`);
  await page.locator(`[data-session-id="${chat}"]`).first().click();
  check('load: the door selects the chat',
    await waitFor(async () => (await health()).selected === chat, 8000));
  await page.locator('.se-control-dock').first().waitFor({ timeout: 8000 });
  await sleep(1500); // the history settles on screen
  return run;
}
const shot = async (page, name) => {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: join(SHOTS, `${name}.png`) });
  console.log(`shot ${join(SHOTS, `${name}.png`)}`);
};
/** The user rows on screen: id, heard state, words (their paragraphs: no eyebrow, no buttons). */
const userRows = (page) => page.evaluate(() => [...document.querySelectorAll('.floor-conversation [data-rail-item]')]
  .map((row) => ({ id: row.getAttribute('data-rail-item'), heard: row.getAttribute('data-heard'),
    words: [...row.querySelectorAll('p, li')].map((block) => block.innerText).join(' ').replace(/\s+/g, ' ').trim() })));
const heldOutcome = (run) => waitFor(() => run.frames.find((f) => f.data.event === 'utterance' && f.data.outcome === 'unsent'
  && f.data.held === true && /yeah/i.test(f.data.text ?? '')), 30000);
/** What the waiting row shows: its state word, a reason if any, its buttons. */
async function waitingRow(page, key) {
  const row = page.locator(`.floor-conversation [data-rail-item="optimistic:${key}"]`);
  if (!await row.waitFor({ timeout: 3000 }).then(() => true, () => false)) return null;
  return {
    heard: await row.getAttribute('data-heard'),
    status: await row.locator('[data-row-status]').innerText().catch(() => ''),
    reasons: await row.locator('.fm-heard-reason').count(),
    buttons: await row.locator('.fm-heard-unsent button').evaluateAll((all) => all.map((b) => b.getAttribute('aria-label'))).catch(() => []),
    row,
  };
}
const mute = (page) => page.getByRole('button', { name: 'Listening — tap to mute', exact: true }).click().catch(() => {});

// ── join: the next spoken message carries the word in front ───────────────────
{
  const run = await open(JOIN_CLIP, MAIN);
  const { page } = run;
  try {
    // Every committed state of the transcript, from now on: how many user rows say "yeah".
    await page.evaluate(() => {
      const yeah = () => [...document.querySelectorAll('.floor-conversation [data-rail-item]')]
        .filter((row) => /\byeah\b/i.test(row.innerText)).length;
      window.__yeah = [yeah()];
      new MutationObserver(() => {
        const now = yeah();
        if (now !== window.__yeah.at(-1)) window.__yeah.push(now);
      }).observe(document.body, { subtree: true, childList: true, characterData: true });
    });
    const before = (await page.evaluate(() => window.__yeah))[0];
    await page.getByRole('button', { name: 'Start conversation', exact: true }).click();

    const held = await heldOutcome(run);
    check('held: the engine holds the one word back, Not sent, marked held', held, JSON.stringify(held?.data));
    const key = held?.data.correlationKey;
    const waiting = await waitingRow(page, key);
    check('waiting: the row stays, its eyebrow says not sent', waiting?.heard === 'unsent' && /not sent/i.test(waiting.status),
      JSON.stringify({ heard: waiting?.heard, status: waiting?.status }));
    check('waiting: no reason ("One word") under it', waiting?.reasons === 0);
    check('waiting: two round buttons, Send and Discard', JSON.stringify(waiting?.buttons) === JSON.stringify(['Send', 'Discard']), JSON.stringify(waiting?.buttons));
    const last = (await userRows(page)).at(-1);
    check('waiting: at the live edge, after the last row', last?.id === `optimistic:${key}`, JSON.stringify(last));
    await shot(page, 'one-word-1-waiting-row');

    const joined = await waitFor(() => run.frames.find((f) => f.data.event === 'held_joined'), 45000);
    check('joined: the next spoken message takes the word in front, as one message',
      joined && JOINED.test(joined.data.text ?? '') && JSON.stringify(joined.data.held) === JSON.stringify([key]), JSON.stringify(joined?.data));
    const into = joined?.data.correlationKey;
    const sent = await waitFor(() => run.frames.find((f) => f.data.event === 'utterance' && f.data.correlationKey === into), 15000);
    check('joined: sent, the joined words', sent?.data.outcome === 'sent' && JOINED.test(sent.data.text ?? ''), JSON.stringify(sent?.data));
    const settled = await waitFor(async () => {
      const rows = await userRows(page);
      const mine = rows.filter((r) => /\byeah\b/i.test(r.words));
      return mine.length === 1 && !mine[0].heard && !mine[0].id.startsWith('optimistic:') && JOINED.test(mine[0].words) ? rows : null;
    }, 30000, 250);
    check('joined: once, as Orca\'s own message; the waiting row is gone', settled, JSON.stringify(await userRows(page)));
    await shot(page, 'one-word-2-joined-message');
    const counts = await page.evaluate(() => window.__yeah);
    const from = counts.indexOf(before + 1);
    check('the word shows exactly once from the hold to the end: no flash, no double',
      from !== -1 && counts.slice(from).every((n) => n === before + 1), JSON.stringify(counts));
    await mute(page);
    check('join: no console errors', run.errors.length === 0, run.errors.slice(0, 3).join(' | '));
  } catch (error) {
    check('join: the run finished', false, String(error?.stack ?? error).split('\n').slice(0, 3).join(' | '));
  } finally {
    await page.goto('about:blank').catch(() => {});
    await run.browser.kill();
  }
}

// ── send: Send sends the word alone ──────────────────────────────────────────
{
  const run = await open(SEND_CLIP, MAIN);
  const { page } = run;
  try {
    await page.getByRole('button', { name: 'Start conversation', exact: true }).click();
    const held = await heldOutcome(run);
    check('held: the one word waits', held, JSON.stringify(held?.data));
    const key = held?.data.correlationKey;
    const waiting = await waitingRow(page, key);
    check('waiting: Send and Discard', JSON.stringify(waiting?.buttons) === JSON.stringify(['Send', 'Discard']), JSON.stringify(waiting?.buttons));
    await waiting?.row.getByRole('button', { name: 'Send', exact: true }).click();
    check('Send: the word alone into this chat, naming it',
      await waitFor(() => run.turns.find((t) => t.resend === true && t.held === key && t.sessionId === MAIN && WORD.test(t.text ?? '')), 5000),
      JSON.stringify(run.turns));
    const settled = await waitFor(async () => {
      const mine = (await userRows(page)).filter((r) => WORD.test(r.words)); // (the joined message above says more)
      return mine.length === 1 && !mine[0].heard && !mine[0].id.startsWith('optimistic:') ? mine[0] : null;
    }, 30000, 250);
    check('Send: the row settles as Orca\'s own message, once', settled, JSON.stringify(await userRows(page)));
    await shot(page, 'one-word-3-sent-alone');
    const next = await waitFor(() => run.frames.find((f) => f.data.event === 'utterance' && f.data.outcome === 'sent' && JOKE.test(f.data.text ?? '')), 45000);
    check('after Send: the next spoken message carries nothing in front', next && !/yeah/i.test(next.data.text), JSON.stringify(next?.data));
    check('after Send: nothing joined', !run.frames.some((f) => f.data.event === 'held_joined'));
    await mute(page);
    check('send: no console errors', run.errors.length === 0, run.errors.slice(0, 3).join(' | '));
  } catch (error) {
    check('send: the run finished', false, String(error?.stack ?? error).split('\n').slice(0, 3).join(' | '));
  } finally {
    await page.goto('about:blank').catch(() => {});
    await run.browser.kill();
  }
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
process.exit(failed.length ? 1 : 0);
