// The voice-floor e2e: a reply that arrives while the user speaks (an agent's message, a finished task) is spoken, but
// never while the user speaks: a reply ready mid-utterance waits, and plays once the utterance has ended.
//   node voice_floor_e2e.mjs <door base> <utterance.wav>
// The fake mic talks for a long while (one run-on sentence). Once the engine hears it start, this script sends the
// test chat a message straight through Orca, as another agent would: a turn the person didn't ask for. Its reply
// must arrive (as text) while the person still talks, no speech may reach the page until the utterance has ended,
// and then the reply plays. The person's words are queued into the chat (Orca's queue) and answered after; the
// script waits until the chat is idle with nothing queued.
import { createRequire } from 'node:module';
import { history, send } from '../../../../tools/orca-client/orca_chat.mjs';

const require = createRequire(new URL('../../../../package.json', import.meta.url));
const { chromium } = require('playwright-core');
import { launchTestBrowser } from './test_browser.mjs';

const BASE = process.argv[2] ?? 'http://127.0.0.1:8852';
const clip = process.argv[3];
// The test chat: FIRE_E2E_CHAT, from e2e_chats.py (a fresh Codex chat per run, or the caller's own).
const CHAT = process.env.FIRE_E2E_CHAT;
if (!CHAT) {
  console.log('FAIL needs FIRE_E2E_CHAT (e2e_chats.py launches a fresh chat per run)');
  process.exit(2);
}
const ASK = 'Reply with exactly this sentence and nothing else: The build finished and every test is green.';

const results = [];
const t0 = Date.now();
const ts = (at = Date.now()) => `${((at - t0) / 1000).toFixed(1)}s`;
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
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, permissions: ['microphone'] });
// Every sound the page starts (the playback authority's AudioBufferSourceNode.start), with its length.
await context.addInitScript(() => {
  window.__starts = [];
  const start = AudioBufferSourceNode.prototype.start;
  AudioBufferSourceNode.prototype.start = function (...a) {
    window.__starts.push({ at: Date.now(), seconds: this.buffer?.duration ?? 0 });
    return start.apply(this, a);
  };
});
const page = await context.newPage();
const errors = [];
const frames = []; // every engine frame on the chat's voice socket, in order: { at, data }
page.on('console', (m) => { if (m.type() === 'error') errors.push(`${m.text()} @ ${m.location()?.url ?? ''}`); });
page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
page.on('websocket', (ws) => {
  if (ws.url().includes('voice-id-setup') || !ws.url().includes(`conversation_id=${CHAT}`)) return;
  ws.on('framereceived', (f) => {
    try {
      const data = JSON.parse(f.payload);
      if (data.audio) delete data.audio;
      frames.push({ at: Date.now(), data });
    } catch {}
  });
});

/** The engine's own word on whether the person is speaking, frame by frame (speech_start … speech_end, and the
 *  detector's state on every `state` frame; a blip back to quiet ends an onset that never became speech). */
function utterances() {
  const spans = [];
  let open = null;
  for (const { at, data } of frames) {
    const speaking = data.event === 'speech_start' ? true
      : data.event === 'speech_end' ? false
        : data.event === 'state' ? data.state !== 'quiet' && data.state !== 'stop' : null;
    if (speaking === true && !open) open = { from: at };
    if (speaking === false && open) { spans.push({ ...open, to: at }); open = null; }
  }
  if (open) spans.push({ ...open, to: Infinity });
  return spans;
}
const inside = (at, spans) => spans.some((s) => at > s.from && at < s.to);
const isMedia = (d) => d.event === 'media' || d.event === 'media_start';
const replyText = () => frames.filter((f) => f.data.event === 'hermes' && f.data.data?.type === 'text');
const idleAndEmpty = async () => {
  const p = await history(CHAT, 1);
  return p && p.working === false && !(p.queuedMessages ?? []).length;
};

try {
  check('setup: the test chat is idle with nothing queued', await waitFor(idleAndEmpty, 30000, 1000));
  await page.goto(`${BASE}/`);
  await page.locator(`[data-session-id="${CHAT}"]`).first().click();
  check('load: the door selects the test chat', await waitFor(async () => (await api('/api/health')).selected === CHAT, 8000));
  await page.locator('.se-control-dock').first().waitFor({ timeout: 8000 });
  await page.getByRole('button', { name: 'Start conversation', exact: true }).click();

  const onset = await waitFor(() => frames.find((f) => f.data.event === 'speech_start'), 20000);
  check('the person starts talking (the engine hears speech_start)', onset);
  const sent = await send(CHAT, ASK);
  check('another agent messages the chat (a turn the person did not ask for)', sent?.ok, JSON.stringify(sent?.error ?? '').slice(0, 160));

  const ended = await waitFor(() => frames.find((f) => f.at > onset.at && f.data.event === 'speech_end'), 60000);
  check('the utterance ends (speech_end)', ended, ended && `after ${((ended.at - onset.at) / 1000).toFixed(1)}s of talking`);
  const spans = utterances();
  const firstText = replyText().find((f) => f.at > onset.at);
  check('precondition: the reply arrived as text while the person was still talking', firstText && inside(firstText.at, spans),
    firstText ? `text at ${ts(firstText.at)}, talking ${spans.map((s) => `${ts(s.from)}-${ts(s.to)}`).join(', ')}` : 'no reply text');

  const played = await waitFor(() => page.evaluate(() => window.__starts.filter((s) => s.seconds > 0.3)).then(
    (starts) => starts.find((s) => s.at > (ended?.at ?? Infinity))), 30000);
  check('then the reply plays (a sound starts after the utterance ended)', played, played && `${played.seconds.toFixed(1)}s of audio at ${ts(played.at)}`);

  const now = utterances();
  const over = frames.filter((f) => isMedia(f.data) && inside(f.at, now));
  check('no speech reached the page while the person was talking', over.length === 0,
    `x${over.length}${over.length ? ` (first at ${ts(over[0].at)}, generation ${over[0].data.generation})` : ''}`);
  const starts = await page.evaluate(() => window.__starts);
  const startedOver = starts.filter((s) => s.seconds > 0.3 && inside(s.at, now));
  check('no sound started while the person was talking', startedOver.length === 0, `x${startedOver.length}`);
  check('no console errors', errors.length === 0, errors.slice(0, 3).join(' | '));
} catch (error) {
  check('voice floor: the run finished', false, String(error?.stack ?? error).split('\n').slice(0, 3).join(' | '));
} finally {
  // The person's words were queued into the chat; let Orca send and answer them, so the chat is left idle.
  const settled = await waitFor(idleAndEmpty, 120000, 1000).catch(() => null);
  console.log(`${settled ? 'the test chat is idle, nothing queued' : 'WARNING: the test chat is still working or has a queued message'}`);
  await page.goto('about:blank').catch(() => {});
  await browser.kill();
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
process.exit(failed.length ? 1 : 0);
