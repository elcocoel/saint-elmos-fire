// The voice after a Stop and a reload: stop the voice mid-answer, reload the page,
// and the next reply must still sound. Words reaching the chat and replies being rendered don't prove it, and neither
// does a speaker (mute) button that no longer turns red. This drives that sequence on the real engine and page:
//
//   1. voice on, a long reply; Stop audio while its phrases are still arriving and queued;
//   2. a reload (⌘R): the fresh page recovers the chat's speech, the stopped reply offers Play;
//   3. Play on it (a burst of 16 phrases): it plays before the mic is on;
//   4. voice on again, then Stop audio;
//   5. a new turn: its reply must sound, through a context built with the mic, at full output; the mute
//      button turns red (aria-pressed) and the reply stops;
//   6. muted, a new turn: not rendered, nothing plays, the bar shows the user's voice and no muted line, Play offered;
//   7. Play on it unmutes and plays it; 8. the reply after that is spoken.
//
//   node stop_reload_voice_e2e.mjs <door base> <silent.wav>
//
// Headless bundled Chromium, a silent fake mic, --disable-audio-output: nothing is said into the chat by voice and nothing reaches the
// speakers. Every Web Audio context, every buffer started and every output gain is recorded by an init script.
import { createRequire } from 'node:module';

const require = createRequire(new URL('../../../../package.json', import.meta.url));
const { chromium } = require('playwright-core');
import { launchTestBrowser } from './test_browser.mjs';

const BASE = process.argv[2] ?? 'http://127.0.0.1:8871';
const silence = process.argv[3];
const CHAT = process.env.FIRE_E2E_CHAT;
if (!CHAT) {
  console.log('FAIL needs FIRE_E2E_CHAT (e2e_chats.py launches a fresh chat per run)');
  process.exit(2);
}
const LONG = 'Reply with exactly these twelve sentences and nothing else, each on its own line: '
  + 'One is the sun. Two is the moon. Three is the sea. Four is the shore. Five is the wind. Six is the rain. '
  + 'Seven is the hill. Eight is the road. Nine is the town. Ten is the bell. Eleven is the lamp. Twelve is the door.';
const SHORT = 'Reply with exactly this sentence and nothing else: The kettle is on and the tea is nearly ready.';

const results = [];
const t0 = Date.now();
const ts = (at = Date.now()) => `${((at - t0) / 1000).toFixed(1)}s`;
const check = (name, ok, detail = '') => {
  results.push({ name, ok: !!ok });
  console.log(`${ok ? 'PASS' : 'FAIL'} [${ts()}] ${name}${detail ? ` — ${detail}` : ''}`);
};
const observe = (what) => console.log(`OBSERVE [${ts()}] ${what}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(predicate, timeoutMs, stepMs = 150) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await predicate();
    if (value) return value;
    await sleep(stepMs);
  }
  return null;
}
const api = async (path) => (await fetch(`${BASE}${path}`)).json();
const post = async (path, body) => (await fetch(`${BASE}${path}`, {
  method: 'POST', headers: { 'Content-Type': 'application/json', Origin: BASE }, body: JSON.stringify(body),
})).json();

const args = ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--disable-audio-output',
  '--autoplay-policy=no-user-gesture-required', `--use-file-for-fake-audio-capture=${silence}`];
const browser = await launchTestBrowser(chromium, { headless: true, args });
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, permissions: ['microphone'] });
// Every AudioContext the page makes (its sample rate: the mic's is 16 kHz), every buffer it starts (on which context,
// how long), and every gain wired to a destination (the playback authority's per-conversation output gain).
await context.addInitScript(() => {
  const w = window;
  w.__contexts = [];
  w.__starts = [];
  w.__outputs = [];
  const Native = w.AudioContext;
  w.AudioContext = class extends Native {
    constructor(...rest) {
      super(...rest);
      w.__contexts.push({ ctx: this, at: Date.now() });
    }
  };
  const indexOf = (ctx) => w.__contexts.findIndex((entry) => entry.ctx === ctx);
  const start = AudioBufferSourceNode.prototype.start;
  AudioBufferSourceNode.prototype.start = function (...rest) {
    w.__starts.push({ at: Date.now(), seconds: this.buffer?.duration ?? 0, context: indexOf(this.context) });
    return start.apply(this, rest);
  };
  const connect = AudioNode.prototype.connect;
  AudioNode.prototype.connect = function (target, ...rest) {
    if (target instanceof AudioDestinationNode && this instanceof GainNode) w.__outputs.push({ node: this, context: indexOf(this.context) });
    return connect.call(this, target, ...rest);
  };
  w.__audio = () => ({
    contexts: w.__contexts.map((entry) => ({ at: entry.at, rate: entry.ctx.sampleRate, state: entry.ctx.state })),
    starts: w.__starts.slice(),
    outputs: w.__outputs.map((entry) => ({ context: entry.context, gain: entry.node.gain.value })),
  });
});
const page = await context.newPage();
const errors = [];
const frames = []; // the engine's frames on the chat's voice socket: { at, data }
const sent = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push(`${m.text()} @ ${m.location()?.url ?? ''}`); });
page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
page.on('websocket', (ws) => {
  if (!ws.url().includes(`conversation_id=${CHAT}`)) return;
  ws.on('framereceived', (f) => {
    try {
      const data = JSON.parse(f.payload);
      delete data.audio;
      frames.push({ at: Date.now(), data });
    } catch {}
  });
  ws.on('framesent', (f) => {
    try {
      const data = JSON.parse(f.payload);
      if (data.event !== 'media') sent.push({ at: Date.now(), data });
    } catch {}
  });
});
const audio = () => page.evaluate(() => window.__audio());
const isMedia = (d) => d.event === 'media' || d.event === 'media_start';
const mediaOf = (turnId) => frames.filter((f) => isMedia(f.data) && (!turnId || f.data.turnId === turnId));
const CONTROLS = '[aria-label="Message speech controls"]';
const muteButton = () => page.locator('.fm-voice-output-mute').first();
const idle = () => waitFor(async () => {
  const health = await api('/api/health');
  return health.selected === CHAT && !health.working;
}, 120000, 1000);

async function openChat() {
  await page.locator(`[data-session-id="${CHAT}"]`).first().click();
  const selected = await waitFor(async () => (await api('/api/health')).selected === CHAT, 10000);
  if (!selected) throw new Error(`the door did not select ${CHAT}`);
  await page.locator('.se-control-dock').first().waitFor({ timeout: 10000 });
}

try {
  await page.goto(`${BASE}/`);
  await page.locator(`[data-session-id="${CHAT}"]`).first().waitFor({ timeout: 20000 });
  await openChat();
  await idle();

  // 1. Voice on, a long reply, Stop audio while it is still arriving.
  await page.getByRole('button', { name: 'Start conversation', exact: true }).click();
  await waitFor(() => frames.find((f) => f.data.event === 'state'), 15000);
  await sleep(1500);
  const first = await post('/api/turn', { text: LONG });
  check('setup: a long turn goes to the test chat', first?.ok !== false, JSON.stringify(first).slice(0, 120));
  const heard = await waitFor(async () => (await audio()).starts.filter((s) => s.seconds > 0.3).length >= 2 && mediaOf().length >= 3, 120000);
  check('setup: the reply sounds (two phrases started)', heard);
  const stoppedTurn = mediaOf()[0]?.data.turnId;
  const stopAudio = page.getByRole('button', { name: 'Stop audio' });
  await stopAudio.waitFor({ timeout: 8000 });
  await stopAudio.click();
  const stopFrame = await waitFor(() => sent.find((f) => f.data.event === 'stop'), 3000);
  check('stop: Stop audio sends the speech-only stop mid-answer', stopFrame, JSON.stringify(stopFrame?.data));
  await idle();
  const spokenBefore = mediaOf(stoppedTurn).length;
  observe(`the stopped turn sent ${spokenBefore} phrase(s) before the Stop; ${(await audio()).starts.length} sound(s) started`);

  // 2. A reload.
  frames.length = 0;
  sent.length = 0;
  await page.reload();
  await page.locator('.floor-conversation').waitFor({ timeout: 20000 });
  const playOffered = await waitFor(async () => (await page.locator(CONTROLS).last().locator('button[aria-label="Play"]').count()) === 1, 30000);
  check('reload: the stopped reply offers Play (recovered)', playOffered);
  await sleep(3000);
  const quiet = await audio();
  check('reload: nothing sounds on its own after the reload', quiet.starts.length === 0, `x${quiet.starts.length}`);

  // 3. Play on the stopped reply, before the mic is on.
  await page.locator(CONTROLS).last().getByRole('button', { name: 'Play' }).click();
  const replayed = await waitFor(async () => (await audio()).starts.length > 0, 20000);
  check('replay: Play on the stopped reply sounds it', replayed);
  const replayContext = (await audio()).starts[0]?.context;
  await sleep(2000);

  // 4. Voice on again, then Stop audio.
  await page.getByRole('button', { name: 'Start conversation', exact: true }).click();
  const ready = await waitFor(() => frames.find((f) => f.data.event === 'state'), 15000);
  check('voice: the socket opens again after the reload', ready);
  await sleep(1500);
  const stopAgain = page.getByRole('button', { name: 'Stop audio' });
  if (await stopAgain.isVisible().catch(() => false)) await stopAgain.click();
  else await page.keyboard.press('Escape');
  await sleep(1500);
  const afterStop = await audio();
  observe(`contexts: ${JSON.stringify(afterStop.contexts)}; replay played on context ${replayContext}`);

  // 5. A new turn: its reply must sound, through a context made with the mic, at full output gain.
  const mark = Date.now();
  const second = await post('/api/turn', { text: SHORT });
  check('next: a new turn goes to the test chat', second?.ok !== false);
  const media = await waitFor(() => frames.find((f) => f.at > mark && isMedia(f.data)), 120000);
  check('next: the engine speaks the new reply on the socket', media, media && `generation ${media.data.generation}`);
  const sounded = await waitFor(async () => (await audio()).starts.find((s) => s.at > mark && s.seconds > 0.3), 20000);
  check('next: the new reply starts playing in the page', sounded, sounded && `${sounded.seconds.toFixed(1)}s on context ${sounded.context}`);
  const now = await audio();
  const micContext = now.contexts.findIndex((c) => c.rate === 16000);
  const playedOn = sounded ? now.contexts[sounded.context] : null;
  const micAt = micContext >= 0 ? now.contexts[micContext].at : null;
  // The playback context must be one made with the voice session (WebKit: a context already playing when the mic
  // takes the route keeps its old output, and on Bluetooth that output is gone).
  const lastMic = now.contexts.filter((c) => c.rate === 16000).at(-1)?.at ?? null;
  check('next: it plays on a context made with the voice session, not the one the replay made before the mic',
    playedOn && lastMic !== null && playedOn.at >= lastMic - 1000 && sounded.context !== replayContext,
    `played on #${sounded?.context} made ${playedOn ? ts(playedOn.at) : '-'}; mic context made ${micAt ? ts(lastMic) : '-'}; replay on #${replayContext}`);
  const gains = now.outputs.filter((o) => o.context === sounded?.context).map((o) => o.gain);
  check('next: its output is not muted', gains.length > 0 && gains.every((g) => g > 0.5), JSON.stringify(gains));
  check('next: it is the reply\'s state, running', playedOn?.state === 'running', playedOn?.state);

  // The mute button: red (pressed) when pressed, and back.
  const before = await muteButton().getAttribute('aria-pressed');
  await muteButton().click();
  const pressed = await waitFor(async () => (await muteButton().getAttribute('aria-pressed')) === 'true', 3000);
  check('mute: the speaker button turns red when pressed', pressed, `aria-pressed ${before} → ${await muteButton().getAttribute('aria-pressed')}`);
  // Muted, the reply stops: nothing plays on silently, so the bar offers no Stop audio.
  const muteAt = Date.now();
  await sleep(1500);
  const playedMuted = (await audio()).starts.filter((s) => s.at > muteAt + 300);
  check('mute: and the reply stops: nothing more is played', playedMuted.length === 0, `x${playedMuted.length}`);
  check('mute: and the bar offers no Stop audio', !(await page.getByRole('button', { name: 'Stop audio' }).isVisible()));
  const muteFrame = await waitFor(() => sent.find((f) => f.data.event === 'output_mute' && f.data.muted === true), 3000);
  check('mute: the engine is told', muteFrame);
  await idle();

  // 6. Muted: the next reply is not rendered; the bar shows the user's voice, not a muted line; the reply gets Play.
  const mutedMark = Date.now();
  const third = await post('/api/turn', { text: SHORT });
  check('muted: a new turn goes to the test chat', third?.ok !== false);
  const ended = await waitFor(() => frames.find((f) => f.at > mutedMark && f.data.event === 'output_end'), 120000);
  check('muted: the reply ends', ended);
  await idle();
  check('muted: the engine renders none of it', !frames.some((f) => f.at > mutedMark && isMedia(f.data)));
  check('muted: nothing plays', !(await audio()).starts.some((s) => s.at > mutedMark));
  check('muted: the bar shows the user\'s voice', await page.locator('[data-status-presence="listening"]').first().isVisible());
  const barText = await page.locator('.se-control-dock').first().innerText();
  check('muted: and says nothing about a mute', !/muted/i.test(barText) && !/Stop audio/.test(barText), barText.replace(/\s+/g, ' ').slice(0, 160));
  const mutedPlay = page.locator(CONTROLS).last().getByRole('button', { name: 'Play' });
  check('muted: the reply offers Play', await waitFor(async () => (await mutedPlay.count()) === 1, 15000));

  // 7. Play on it unmutes and plays it.
  const playMark = Date.now();
  await mutedPlay.click();
  check('play: unmutes', await waitFor(async () => (await muteButton().getAttribute('aria-pressed')) === 'false', 3000));
  check('play: and the reply sounds', await waitFor(async () => (await audio()).starts.some((s) => s.at > playMark), 20000));
  check('play: the engine is told', await waitFor(() => sent.find((f) => f.at > playMark && f.data.event === 'output_mute' && f.data.muted === false), 3000));
  await idle();
  await sleep(4000);

  // 8. The reply after the unmute is spoken.
  const afterMark = Date.now();
  const fourth = await post('/api/turn', { text: SHORT });
  check('unmuted: a new turn goes to the test chat', fourth?.ok !== false);
  check('unmuted: the engine speaks it', await waitFor(() => frames.find((f) => f.at > afterMark && isMedia(f.data)), 120000));
  check('unmuted: and it sounds', await waitFor(async () => (await audio()).starts.some((s) => s.at > afterMark && s.seconds > 0.3), 20000));
  await idle();
  const unexpected = errors.filter((e) => !/favicon/.test(e));
  check('page: no console errors', unexpected.length === 0, unexpected.slice(0, 3).join(' | '));
} catch (error) {
  check('stop-reload: the run finished', false, String(error?.stack ?? error).split('\n').slice(0, 3).join(' | '));
} finally {
  await page.goto('about:blank').catch(() => {});
  await browser.kill();
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
process.exit(failed.length ? 1 : 0);
