// The unsent-edge e2e: words that did not go out live only at the live edge. Send, Discard, or they join the
// next message.
//   mute: the first case. The fake mic says "What are the best", pauses, and goes on. At the pause (its first partial) the
//         mic is muted: the engine ends the utterance (POST /api/heard {mute}) and its words wait, Not sent, last in the
//         chat, with two round icon buttons, Send and Discard. A typed message then takes them in front, as one message
//         ("What are the best, ..."): the waiting row leaves in the same moment the joined message shows, and Orca's
//         own row settles it, once.
//   discard: the same clip, muted at the same pause: Discard takes the row away (and the engine's copy), and the next
//         typed message goes alone.
//   node voice_input_unsent_e2e.mjs <door base> <clip.wav> [shots dir]
// The fake mic plays a WAV into Chrome's fake capture device (no sound is played); Chrome is headless and muted. Shots
// of the waiting row, light and dark, go to the shots dir.
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

const require = createRequire(new URL('../../../../package.json', import.meta.url));
const { chromium } = require('playwright-core');
import { launchTestBrowser } from './test_browser.mjs';

const BASE = process.argv[2] ?? 'http://127.0.0.1:8854';
const CLIP = process.argv[3];
const SHOTS = process.argv[4] || process.env.FIRE_SHOTS_DIR || '';
const MAIN = process.env.FIRE_E2E_CHAT;
if (!MAIN || !CLIP) {
  console.log('FAIL needs <clip.wav> and FIRE_E2E_CHAT (e2e_chats.py launches a fresh one per run)');
  process.exit(2);
}
const HALF = /what are the best/i;
const TYPED = 'Reply with the single word: noted.';
const AFTER = 'Reply with the single word: done.';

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
/** Is the selected chat's turn running (the engine's first chat_state frame)? */
async function chatWorking() {
  const response = await fetch(`${BASE}/api/events`);
  const reader = response.body.getReader();
  let text = '';
  while ((text.match(/\n\n/g) ?? []).length < 2) {
    const { value, done } = await reader.read();
    if (done) break;
    text += new TextDecoder().decode(value);
  }
  reader.cancel().catch(() => {});
  return !!JSON.parse(text.split('\n\n')[1].replace(/^data: /, '')).working;
}

async function open(chat) {
  const args = ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream',
    '--autoplay-policy=no-user-gesture-required', `--use-file-for-fake-audio-capture=${CLIP}`];
  const browser = await launchTestBrowser(chromium, { headless: true, args });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, permissions: ['microphone'], colorScheme: 'light' });
  const page = await context.newPage();
  const run = { browser, page, errors: [], frames: [], posts: [] };
  page.on('console', (m) => { if (m.type() === 'error') run.errors.push(`${m.text()} @ ${m.location()?.url ?? ''}`); });
  page.on('pageerror', (e) => run.errors.push(`pageerror: ${e.message}`));
  page.on('request', (request) => {
    const url = request.url();
    if (request.method() === 'POST' && (url.endsWith('/api/turn') || url.endsWith('/api/heard'))) {
      try { run.posts.push({ url: url.slice(url.lastIndexOf('/api/')), body: JSON.parse(request.postData() ?? '{}') }); } catch {}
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
  check('load: the door selects the chat', await waitFor(async () => (await health()).selected === chat, 8000));
  await page.locator('.se-control-dock').first().waitFor({ timeout: 8000 });
  await sleep(1500); // the history settles on screen
  return run;
}
const shot = async (page, name, locator) => {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  const path = join(SHOTS, `${name}.png`);
  if (locator) await locator.screenshot({ path });
  else await page.screenshot({ path });
  console.log(`shot ${path}`);
};
const userRows = (page) => page.evaluate(() => [...document.querySelectorAll('.floor-conversation [data-rail-item]')]
  .map((row) => ({ id: row.getAttribute('data-rail-item'), heard: row.getAttribute('data-heard'),
    words: [...row.querySelectorAll('p, li')].map((block) => block.innerText).join(' ').replace(/\s+/g, ' ').trim() })));
/** The conversation's rows (user and agent), in order, for "last at the live edge". */
const allRows = (page) => page.evaluate(() => [...document.querySelectorAll('.floor-conversation [data-rail-item], .floor-conversation [data-chat-find-item]')]
  .map((row) => row.getAttribute('data-rail-item') ?? row.getAttribute('data-chat-find-item')));
const muteButton = (page) => page.getByRole('button', { name: 'Listening — tap to mute', exact: true });
/** Start the conversation, and mute at the first partial ("What are the best", at the clip's pause). */
async function muteMidSentence(run) {
  const { page } = run;
  await page.getByRole('button', { name: 'Start conversation', exact: true }).click();
  const partial = await waitFor(() => run.frames.find((f) => f.data.partial === true && HALF.test(f.data.text ?? '')), 40000, 50);
  check('heard: the first words arrive as a partial', partial, JSON.stringify(partial?.data.text));
  await muteButton(page).click();
  const key = partial?.data.correlationKey;
  check('mute: the page asks the engine to end the utterance',
    await waitFor(() => run.posts.find((p) => p.url === '/api/heard' && p.body.action === 'mute' && p.body.sessionId === MAIN), 3000),
    JSON.stringify(run.posts));
  const outcome = await waitFor(() => run.frames.find((f) => f.data.event === 'utterance' && f.data.correlationKey === key), 10000);
  check('mute: the words are Not sent, whole, nothing sent', outcome?.data.outcome === 'unsent' && HALF.test(outcome.data.text ?? ''),
    JSON.stringify(outcome?.data));
  const row = page.locator(`.floor-conversation [data-rail-item="optimistic:${key}"]`);
  const drawn = await row.waitFor({ timeout: 3000 }).then(() => true, () => false);
  check('waiting: the row says not sent', drawn && (await row.getAttribute('data-heard')) === 'unsent'
    && /not sent/i.test(await row.locator('[data-row-status]').innerText().catch(() => '')));
  const labels = await row.locator('.fm-heard-unsent button').evaluateAll((all) => all.map((b) => b.getAttribute('aria-label'))).catch(() => []);
  check('waiting: two round icon buttons, Send and Discard', JSON.stringify(labels) === JSON.stringify(['Send', 'Discard']), JSON.stringify(labels));
  const round = await row.locator('.fm-heard-unsent button').evaluateAll((all) => all.map((b) => {
    const style = getComputedStyle(b);
    return { w: b.offsetWidth, h: b.offsetHeight, radius: style.borderTopLeftRadius, text: b.innerText.trim() };
  })).catch(() => []);
  check('waiting: small circles with icons, no words', round.length === 2 && round.every((b) => b.w === b.h && b.w > 0 && b.text === ''
    && parseFloat(b.radius) >= b.w / 2), JSON.stringify(round));
  const boxes = await row.evaluate((el) => {
    const rect = (node) => { if (!node) return null; const r = node.getBoundingClientRect(); return { top: Math.round(r.top), bottom: Math.round(r.bottom) }; };
    const words = [...el.querySelectorAll('p, li')].at(-1);
    const group = el.querySelector('.fm-heard-unsent');
    const turn = el.firstElementChild;
    const style = (node) => node ? (({ marginTop, marginBottom, display }) => ({ marginTop, marginBottom, display }))(getComputedStyle(node)) : null;
    return { words: rect(words), group: rect(group), turn: rect(turn), row: rect(el), wordsStyle: style(words), groupStyle: style(group),
      turnStyle: style(turn), rowStyle: style(el) };
  });
  check('waiting: the circles sit under the words, not on them', boxes.words && boxes.group && boxes.group.top >= boxes.words.bottom,
    JSON.stringify(boxes));
  const order = await allRows(page);
  check('waiting: at the live edge, the last row of its chat', order.at(-1) === `optimistic:${key}`, JSON.stringify(order.slice(-3)));
  // Nothing goes out later, either: the utterance ended at the mute.
  await sleep(4000);
  check('mute: no message went out after the mute', !run.frames.some((f) => f.data.event === 'utterance' && f.data.outcome === 'sent'));
  return { key, row };
}

// ── mute, then a typed message: the half sentence goes in front of it ─────────
{
  const run = await open(MAIN);
  const { page } = run;
  try {
    await page.evaluate(() => {
      const half = () => [...document.querySelectorAll('.floor-conversation [data-rail-item]')]
        .filter((row) => /what are the best/i.test(row.innerText)).length;
      window.__half = [half()];
      new MutationObserver(() => {
        const now = half();
        if (now !== window.__half.at(-1)) window.__half.push(now);
      }).observe(document.body, { subtree: true, childList: true, characterData: true });
    });
    const before = (await page.evaluate(() => window.__half))[0];
    const { key, row } = await muteMidSentence(run);
    await shot(page, 'unsent-1-light', row);
    await page.emulateMedia({ colorScheme: 'dark' });
    await sleep(400);
    await shot(page, 'unsent-2-dark', row);
    await shot(page, 'unsent-3-window-dark', null);
    await page.emulateMedia({ colorScheme: 'light' });
    await sleep(400);
    await shot(page, 'unsent-3-window', null);

    const textarea = page.locator('textarea.se-composer-textarea');
    await textarea.fill(TYPED);
    await textarea.press('Enter');
    const posted = await waitFor(() => run.posts.find((p) => p.url === '/api/turn' && Array.isArray(p.body.joins)), 5000);
    check('typed: the waiting words go in front, as one message, named',
      posted && HALF.test(posted.body.text) && posted.body.text.toLowerCase().includes(TYPED.toLowerCase().replace(/\.$/, ''))
      && JSON.stringify(posted.body.joins) === JSON.stringify([key]), JSON.stringify(posted?.body));
    const settled = await waitFor(async () => {
      const mine = (await userRows(page)).filter((r) => HALF.test(r.words));
      return mine.length === 1 && !mine[0].heard && !mine[0].id.startsWith('optimistic:') && !mine[0].id.startsWith('typed:') ? mine[0] : null;
    }, 30000, 250);
    check('typed: once, as Orca\'s own message; the waiting row is gone', settled, JSON.stringify(await userRows(page)));
    const counts = await page.evaluate(() => window.__half);
    const from = counts.indexOf(before + 1);
    check('the words show exactly once from the mute to the end: no flash, no double',
      from !== -1 && counts.slice(from).every((n) => n === before + 1), JSON.stringify(counts));
    await shot(page, 'unsent-4-joined', null);
    check('mute: no console errors', run.errors.length === 0, run.errors.slice(0, 3).join(' | '));
  } catch (error) {
    check('mute: the run finished', false, String(error?.stack ?? error).split('\n').slice(0, 3).join(' | '));
  } finally {
    await page.goto('about:blank').catch(() => {});
    await run.browser.kill();
  }
}

// ── Discard: the row and its words are gone ─────────────────────────────────
{
  await waitFor(async () => !(await chatWorking()), 30000, 250); // the typed turn above has finished
  const run = await open(MAIN);
  const { page } = run;
  try {
    const { key, row } = await muteMidSentence(run);
    await row.getByRole('button', { name: 'Discard', exact: true }).click();
    check('Discard: the row leaves', await waitFor(async () => (await row.count()) === 0, 3000));
    check('Discard: the engine forgets the words',
      await waitFor(() => run.posts.find((p) => p.url === '/api/heard' && p.body.action === 'discard' && p.body.key === key), 3000),
      JSON.stringify(run.posts));
    const textarea = page.locator('textarea.se-composer-textarea');
    await textarea.fill(AFTER);
    await textarea.press('Enter');
    const settled = await waitFor(async () => (await userRows(page)).find((r) => !r.heard && r.words.includes(AFTER.replace(/\.$/, ''))), 30000, 250);
    check('after Discard: the next message goes alone', settled && !HALF.test(settled.words), JSON.stringify(settled));
    check('after Discard: nothing named in front', !run.posts.some((p) => p.url === '/api/turn' && p.body.joins));
    check('discard: no console errors', run.errors.length === 0, run.errors.slice(0, 3).join(' | '));
  } catch (error) {
    check('discard: the run finished', false, String(error?.stack ?? error).split('\n').slice(0, 3).join(' | '));
  } finally {
    await page.goto('about:blank').catch(() => {});
    await run.browser.kill();
  }
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
process.exit(failed.length ? 1 : 0);
