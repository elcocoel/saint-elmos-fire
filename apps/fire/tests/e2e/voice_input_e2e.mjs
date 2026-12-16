// The voice-input e2e: an utterance belongs to the pane it began in until it ends.
// Two panes, the first chat in pane 1 with the voice on it. The fake mic says one sentence with a pause in the middle
// ("... the moon and" — pause — "then three about Mars."). At the pause the engine sends the first half as a partial;
// the person then clicks pane 2. The words must keep growing in pane 1, be sent to the first chat whole and once,
// become the sent message in place there, and only then does the voice move to pane 2's chat (nothing reaches it).
// The orb is honest about it: while the sentence is still being heard in pane 1, pane 2's dock shows no voice
// (its orb idle, no wave), however the words grow in pane 1; once the sentence lands there, the voice moves and pane 2's
// orb listens. Shots, when a folder is given: A speaking, B clicked, B idle while A's line grows, the sentence landed
// in A, B live.
//   node voice_input_e2e.mjs <door base> <sentence.wav> [shots dir]
// The fake mic plays a WAV into Chrome's fake capture device (no sound is played); Chrome is headless and muted.
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

const require = createRequire(new URL('../../../../package.json', import.meta.url));
const { chromium } = require('playwright-core');
import { launchTestBrowser } from './test_browser.mjs';

const BASE = process.argv[2] ?? 'http://127.0.0.1:8854';
const clip = process.argv[3];
const SHOTS = process.argv[4] || process.env.FIRE_SHOTS_DIR || '';
const MAIN = process.env.FIRE_E2E_CHAT;
const OTHER = process.env.FIRE_E2E_SECOND_CHAT;
if (!MAIN || !OTHER || !clip) {
  console.log('FAIL needs <sentence.wav>, FIRE_E2E_CHAT and FIRE_E2E_SECOND_CHAT (e2e_chats.py launches fresh ones per run)');
  process.exit(2);
}
const FIRST = /facts about the moon/i;
// The ears punctuate the half after the pause as they hear it start ("Then three about Mars." or "Then, three about
// Mars", as the audio's chunks fall): the words are what count.
const WHOLE = /moon,? and,? then,? three .*mars/i;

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
async function surface(body) {
  const response = await fetch(`${BASE}/api/surface`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: BASE }, body: JSON.stringify(body),
  });
  return response.json();
}
const act = (action, args = {}) => surface({ operation: 'invoke', action, arguments: args });
const health = async () => (await fetch(`${BASE}/api/health`)).json();

const args = ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream',
  '--autoplay-policy=no-user-gesture-required', `--use-file-for-fake-audio-capture=${clip}`];
const browser = await launchTestBrowser(chromium, { headless: true, args });
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, permissions: ['microphone'] });
const page = await context.newPage();
const errors = [];
const frames = []; // { at, chat, dir, data }
const sockets = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push(`${m.text()} @ ${m.location()?.url ?? ''}`); });
page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
page.on('websocket', (ws) => {
  if (!ws.url().includes('/api/ws') || ws.url().includes('voice-id-setup')) return;
  const chat = new URL(ws.url()).searchParams.get('conversation_id');
  sockets.push({ at: Date.now(), chat });
  ws.on('framereceived', (f) => {
    try { frames.push({ at: Date.now(), chat, dir: 'in', data: JSON.parse(f.payload) }); } catch {}
  });
  ws.on('framesent', (f) => {
    try {
      const data = JSON.parse(f.payload);
      if (data.event !== 'media') frames.push({ at: Date.now(), chat, dir: 'out', data });
      else frames.push({ at: Date.now(), chat, dir: 'media', data: null });
    } catch {}
  });
});
const shot = async (name) => {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: join(SHOTS, `${name}.png`) });
  console.log(`shot ${join(SHOTS, `${name}.png`)}`);
};
/** The text of each user row in pane n (1-based), with its state. */
const paneRows = (n) => page.evaluate((index) => {
  const panes = [...document.querySelectorAll('[data-tab-group-id]')];
  const pane = panes[index - 1];
  if (!pane) return null;
  return [...pane.querySelectorAll('[data-rail-item]')].map((row) => ({
    id: row.getAttribute('data-rail-item'), heard: row.getAttribute('data-heard'), text: row.innerText,
  }));
}, n);
const userText = (row) => (row?.text ?? '').replace(/\s+/g, ' ');
/** Each pane's voice as its dock draws it (orb: the orb's state, null with no dock in that pane; wave: the listening
 *  wave is there), and whether pane 1 still has a line being heard: read in one go, so they belong together. */
const voiceNow = () => page.evaluate(() => {
  const panes = [...document.querySelectorAll('[data-tab-group-id]')];
  const voice = (pane) => {
    const orb = pane?.querySelector('.se-voice-orb');
    return { orb: orb ? orb.getAttribute('data-state') : null, wave: !!pane?.querySelector('[data-status-presence="listening"]') };
  };
  const heard = [...(panes[0]?.querySelectorAll('[data-rail-item][data-heard="listening"]') ?? [])];
  return { at: Date.now(), a: voice(panes[0]), b: voice(panes[1]), aHeard: heard.map((row) => row.innerText.replace(/\s+/g, ' ')).join(' ') };
});

const samples = []; // voiceNow() readings from the click on
let sampling = false;
try {
  await page.goto(`${BASE}/`);
  const ready = await waitFor(async () => (await (await fetch(`${BASE}/api/surface`)).json()).doors?.fire >= 1, 15000);
  check('load: the page opens its surface socket', ready);
  await waitFor(async () => {
    const chats = (await act('view.read')).result?.chats ?? [];
    return chats.some((c) => c.id === MAIN) && chats.some((c) => c.id === OTHER);
  }, 30000, 500);
  await act('chats.open', { chat: MAIN });
  const split = await act('panes.split', { chat: OTHER, side: 'right' });
  check('two panes: the second chat beside the first', split.ok && split.result?.view?.layout === '1 | 2', split.result?.said ?? split.message);
  const focused = await act('panes.focus', { pane: 1 });
  check('pane 1 has the voice', focused.ok && await waitFor(async () => (await health()).selected === MAIN, 8000), focused.result?.said);
  await page.locator('.se-control-dock').first().waitFor({ timeout: 8000 });
  await sleep(1000);

  await page.getByRole('button', { name: 'Start conversation', exact: true }).click();
  check('voice: the socket dials the first chat', await waitFor(() => sockets.find((s) => s.chat === MAIN), 8000));
  const partial = await waitFor(() => frames.find((f) => f.chat === MAIN && f.dir === 'in' && f.data.event === 'text'
    && f.data.partial === true && FIRST.test(f.data.text ?? '')), 45000);
  check('heard: the first half arrives as a partial', partial, JSON.stringify(partial?.data.text));
  const key = partial?.data.correlationKey;
  const listening = await waitFor(async () => (await paneRows(1))?.find((r) => r.heard === 'listening' && FIRST.test(r.text)), 3000);
  check('drawn: one growing line in pane 1, marked as listening', listening, JSON.stringify(listening));
  const before = await voiceNow();
  check('orb: pane 1\'s orb listens and its wave follows the words', before.a.orb === 'listening' && before.a.wave, JSON.stringify(before.a));
  await shot('1-a-speaking');

  // The person clicks pane 2 mid-sentence. From here until well after the voice has moved, each pane's voice is read
  // about every 80 ms.
  sampling = true;
  const sampler = (async () => {
    while (sampling) {
      const now = await voiceNow().catch(() => null);
      if (now) samples.push(now);
      await sleep(80);
    }
  })();
  const clickedAt = Date.now();
  const pane2 = page.locator('[data-tab-group-id]').nth(1);
  const box = await pane2.boundingBox();
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 3);
  check('click: the lane moves to the second chat', await waitFor(async () => (await health()).selected === OTHER, 8000));
  await sleep(300);
  check('click: the first chat\'s session is not discarded', !frames.some((f) => f.chat === MAIN && f.dir === 'out'
    && (f.data.event === 'discard' || f.data.event === 'stop') && f.at >= clickedAt && f.at < clickedAt + 300));
  const stillInPane1 = await paneRows(1);
  check('click: the line stays in pane 1 (the pane it began in), still listening',
    stillInPane1?.some((r) => r.heard === 'listening' && FIRST.test(r.text)), JSON.stringify(stillInPane1));
  await shot('2-clicked-b');
  // The rest of the sentence ("then three about Mars.") grows pane 1's line while pane 2 is in front.
  const grown = await waitFor(async () => {
    const now = await voiceNow();
    return /then/i.test(now.aHeard) || !now.aHeard ? now : null; // grown, or no longer being heard (read late)
  }, 20000, 50);
  check('orb: while pane 1\'s line grows, pane 2\'s orb is idle and has no wave',
    grown && /then/i.test(grown.aHeard) && grown.b.orb === 'idle' && !grown.b.wave,
    JSON.stringify(grown && { b: grown.b, aHeard: grown.aHeard }));
  await shot('3-b-idle-while-a-grows');

  const final = await waitFor(() => frames.find((f) => f.chat === MAIN && f.dir === 'in' && f.data.event === 'text'
    && f.data.complete === true && f.data.correlationKey === key), 30000);
  check('final: the whole sentence, on the first chat\'s own socket', final && WHOLE.test(final.data.text ?? ''), JSON.stringify(final?.data.text));
  // The outcome names its chat; it comes on whichever socket is open when Orca's send returns (here, as a rule, the
  // second chat's: the voice moves on at the final).
  const outcome = await waitFor(() => frames.find((f) => f.dir === 'in' && f.data?.event === 'utterance' && f.data.correlationKey === key), 15000);
  check('sent: to the first chat', outcome?.data.outcome === 'sent' && outcome.data.chat === MAIN,
    `${JSON.stringify(outcome?.data)} on the ${outcome?.chat === MAIN ? 'first' : 'second'} chat's socket`);
  const discardBeforeFinal = frames.some((f) => f.chat === MAIN && f.dir === 'out' && f.data.event === 'discard' && final && f.at < final.at);
  check('nothing discarded before the final', !discardBeforeFinal);
  const moved = await waitFor(() => sockets.find((s) => s.chat === OTHER), 15000);
  check('then the voice moves to pane 2\'s chat', moved && final && moved.at >= final.at, moved ? `${moved.at - final.at} ms after the final` : '');
  const settled = await waitFor(async () => {
    const rows = await paneRows(1);
    const mine = rows?.filter((r) => WHOLE.test(userText(r)));
    return mine?.length === 1 && !mine[0].heard && !mine[0].id.startsWith('optimistic:') ? mine : null;
  }, 30000, 250);
  check('settled: once, as Orca\'s own message, in pane 1', settled, JSON.stringify(await paneRows(1)));
  await shot('4-sentence-lands-in-a');
  // Then pane 2's orb listens: the voice is its chat's now.
  const live = await waitFor(async () => {
    const now = await voiceNow();
    return now.b.orb === 'listening' && now.b.wave ? now : null;
  }, 15000, 100);
  check('orb: once the voice has moved, pane 2\'s orb listens and has its wave', live, JSON.stringify(live?.b ?? (await voiceNow()).b));
  await shot('5-b-live');
  sampling = false;
  await sampler;
  const waiting = samples.filter((s) => s.at >= clickedAt && s.aHeard);
  const reacted = waiting.filter((s) => s.b.orb === 'listening' || s.b.wave);
  check('orb: in every reading while pane 1 still heard the sentence, pane 2\'s orb was idle with no wave',
    waiting.filter((s) => s.b.orb === 'idle').length >= 5 && reacted.length === 0,
    `${waiting.length} readings, ${reacted.length} reacting${reacted[0] ? `: ${JSON.stringify(reacted[0])}` : ''}`);
  const firstLive = samples.find((s) => s.b.orb === 'listening');
  check('orb: pane 2\'s orb first listens after the final', firstLive && final && firstLive.at >= final.at,
    firstLive && final ? `${firstLive.at - final.at} ms after the final` : '');
  const leaked = (await paneRows(2))?.filter((r) => WHOLE.test(userText(r)) || FIRST.test(userText(r)));
  check('nothing landed in pane 2', leaked && leaked.length === 0, JSON.stringify(leaked));
  check('no console errors', errors.length === 0, errors.slice(0, 3).join(' | '));
} catch (error) {
  check('voice input: the run finished', false, String(error?.stack ?? error).split('\n').slice(0, 3).join(' | '));
} finally {
  sampling = false;
  await page.goto('about:blank').catch(() => {});
  await browser.kill();
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
process.exit(failed.length ? 1 : 0);
