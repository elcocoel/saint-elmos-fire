// The long Push-to-Talk hold e2e: the user's lost message, replayed on the real build.
//   node ptt_long_hold_e2e.mjs <door base> <talk.wav> <lead seconds> <speech seconds> <talk text>
// The fake mic loops <lead> s of silence then <speech> s of gapless speech (the text four times round). Conversation
// starts in the silence and switches to Push to Talk. Another agent asks the chat for a long reply; while it plays,
// the orb is pressed and held 45 s; 12 s in, a second message makes a new reply want to start; then the release.
// Everything held must be transcribed and sent, the press must stop the playing reply, and nothing may play or
// arrive as speech until the release.
import { createRequire } from 'node:module';
import { history, send } from '../../../../tools/orca-client/orca_chat.mjs';

const require = createRequire(new URL('../../../../package.json', import.meta.url));
const { chromium } = require('playwright-core');
import { launchTestBrowser } from './test_browser.mjs';

const [BASE, clip, leadArg, speechArg, TALK] = process.argv.slice(2);
const LEAD = Number(leadArg);
const SPEECH = Number(speechArg);
const LOOP = LEAD + SPEECH;
const HOLD_S = 45;
const CHAT = process.env.FIRE_E2E_CHAT;
if (!CHAT) {
  console.log('FAIL needs FIRE_E2E_CHAT (e2e_chats.py launches a fresh chat per run)');
  process.exit(2);
}
const ASK1 = 'Reply with exactly this text and nothing else: The first box is the core. The second box is the ears. '
  + 'The third box is the small voice. After those come the rest, by tier, in the order the queue fetches them. '
  + 'Each one shows its size, and nothing downloads until you say yes. When they are done, the setup page closes.';
const ASK2 = 'Reply with exactly this sentence and nothing else: The build finished and every test is green.';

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
const words = (text) => (text.toLowerCase().match(/[a-z']+/g) ?? []);

const args = ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--disable-audio-output',
  '--autoplay-policy=no-user-gesture-required', `--use-file-for-fake-audio-capture=${clip}`];
const browser = await launchTestBrowser(chromium, { headless: true, args });
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, permissions: ['microphone'] });
await context.addInitScript(() => {
  window.__starts = [];
  const start = AudioBufferSourceNode.prototype.start;
  AudioBufferSourceNode.prototype.start = function (...a) {
    window.__starts.push({ at: Date.now(), seconds: this.buffer?.duration ?? 0 });
    return start.apply(this, a);
  };
  const md = navigator.mediaDevices;
  if (!md) return;
  const original = md.getUserMedia.bind(md);
  md.getUserMedia = async (c) => {
    const stream = await original(c);
    window.__micOpenedAt ??= Date.now();
    return stream;
  };
});
const page = await context.newPage();
const errors = [];
const received = []; // engine → page, { at, data } (audio stripped)
const sent = [];     // page → engine
page.on('console', (m) => { if (m.type() === 'error') errors.push(`${m.text()} @ ${m.location()?.url ?? ''}`); });
page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
page.on('websocket', (ws) => {
  if (ws.url().includes('voice-id-setup') || !ws.url().includes(`conversation_id=${CHAT}`)) return;
  const keep = (into) => (f) => {
    try {
      const data = JSON.parse(f.payload);
      if (data.audio) { data.samples = Buffer.from(data.audio, 'base64').length / 4; delete data.audio; }
      into.push({ at: Date.now(), data });
    } catch {}
  };
  ws.on('framereceived', keep(received));
  ws.on('framesent', keep(sent));
});

async function orcaItems() {
  const controller = new AbortController();
  const response = await fetch(`${BASE}/api/events`, { signal: controller.signal });
  const reader = response.body.getReader();
  let text = '';
  while (!text.includes('\n\n')) {
    const { value, done } = await reader.read();
    if (done) break;
    text += new TextDecoder().decode(value);
  }
  controller.abort();
  return JSON.parse(text.split('\n\n')[0].replace(/^data: /, '')).items ?? [];
}
const idleAndEmpty = async () => {
  const p = await history(CHAT, 1);
  return p && p.working === false && !(p.queuedMessages ?? []).length;
};
const isMedia = (d) => d.event === 'media' || d.event === 'media_start';
const replyText = () => received.filter((f) => f.data.event === 'hermes' && f.data.data?.type === 'text');
const sounds = () => page.evaluate(() => window.__starts.filter((s) => s.seconds > 0.3));

try {
  check('setup: the test chat is idle with nothing queued', await waitFor(idleAndEmpty, 30000, 1000));
  await page.goto(`${BASE}/`);
  await page.locator(`[data-session-id="${CHAT}"]`).first().click();
  check('load: the door selects the test chat', await waitFor(async () => (await api('/api/health')).selected === CHAT, 8000));
  await page.locator('.se-control-dock').first().waitFor({ timeout: 8000 });
  await page.getByRole('button', { name: 'Start conversation', exact: true }).click();
  await waitFor(() => received.find((f) => f.data.event === 'dispatch_state'), 8000);
  await page.getByRole('button', { name: 'Push to talk', exact: true }).click();
  const ptt = await waitFor(() => received.find((f) => f.data.event === 'dispatch_state' && f.data.mode === 'release'), 5000);
  const micAt = await page.evaluate(() => window.__micOpenedAt);
  check('Push to Talk acknowledged inside the clip\'s lead silence', ptt && micAt && ptt.at - micAt < LEAD * 1000,
    ptt && micAt ? `${((ptt.at - micAt) / 1000).toFixed(1)}s after the mic opened` : 'no ack');
  check('no turn from the open mic before the switch', !sent.some((f) => f.data.event === 'flush')
    && !received.some((f) => f.data.event === 'text' && f.data.role === 'user'));

  // A reply is playing.
  const asked = Date.now();
  check('another agent asks for a long reply', (await send(CHAT, ASK1))?.ok);
  const playing = await waitFor(async () => (await sounds()).find((s) => s.at > asked), 90000, 200);
  check('a reply is playing', playing, playing && `${playing.seconds.toFixed(1)}s phrase at ${ts(playing.at)}`);

  // Press where the clip has 45 s of speech ahead (the loop: LEAD s silence, then SPEECH s of speech).
  const position = () => ((Date.now() - micAt) / 1000) % LOOP;
  await waitFor(() => position() >= LEAD + 1 && position() + HOLD_S + 1 <= LOOP, 90000, 50);
  const orb = page.locator('button.se-voice-orb');
  const box = await orb.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  const pressAt = Date.now();
  const pressPos = position();
  await page.mouse.down();
  const stillPlaying = (await sounds()).filter((s) => s.at > asked).length;
  await sleep(12000);
  check('mid-hold, another agent messages the chat', (await send(CHAT, ASK2))?.ok);
  await sleep(HOLD_S * 1000 - (Date.now() - pressAt));
  const releaseAt = Date.now();
  await page.mouse.up();
  console.log(`held ${((releaseAt - pressAt) / 1000).toFixed(1)}s, clip ${pressPos.toFixed(1)}s → ${(pressPos + (releaseAt - pressAt) / 1000).toFixed(1)}s`);

  // The press stopped the playing reply.
  const stop = sent.find((f) => f.at >= pressAt && f.data.event === 'stop' && f.data.target === 'playback');
  check('the press stopped the playing reply (stop, source barge)', stillPlaying && stop && stop.at - pressAt < 1500,
    stop ? `${stop.at - pressAt} ms after the press, source=${stop.data.source}` : 'no stop frame');

  // Every frame of the hold left the page.
  const held = sent.filter((f) => f.data.event === 'media' && f.at >= pressAt && f.at <= releaseAt + 300);
  const gaps = held.slice(1).map((f, i) => f.at - held[i].at);
  const samples = held.reduce((n, f) => n + (f.data.samples ?? 0), 0);
  const rate = await page.evaluate(() => window.__micRate ?? null);
  check('the hold streamed without a gap', held.length > 0 && Math.max(...gaps) < 400
    && held[0].at - pressAt < 1500 && releaseAt - held.at(-1).at < 400,
    `${held.length} frames, ${samples} samples${rate ? ` at ${rate} Hz` : ''}, largest gap ${Math.max(0, ...gaps)} ms`);

  // Nothing spoke over the hold.
  const overMedia = received.filter((f) => isMedia(f.data) && f.at > pressAt + 500 && f.at < releaseAt);
  check('no speech reached the page during the hold', overMedia.length === 0, `x${overMedia.length}`);
  const overSound = (await sounds()).filter((s) => s.at > pressAt + 500 && s.at < releaseAt);
  check('no sound started during the hold', overSound.length === 0, `x${overSound.length}`);
  const second = replyText().find((f) => f.at > pressAt + 12000);
  check('precondition: the new reply arrived (as text) while the key was down', second && second.at < releaseAt,
    second ? `at ${ts(second.at)}, release ${ts(releaseAt)}` : 'no reply text during the hold');

  // All of it transcribed and sent.
  const flushed = await waitFor(() => received.find((f) => f.at > releaseAt && f.data.event === 'flush_complete'), 30000);
  check('the release flushed and the engine receipted it', flushed);
  const final = await waitFor(() => received.find((f) => f.at > pressAt && f.data.event === 'text'
    && f.data.role === 'user' && f.data.complete && f.data.text), 30000);
  const heard = words(final?.data.text ?? '');
  const vocab = new Set(words(TALK));
  const perSecond = words(TALK).length / (SPEECH / 4);
  const expected = Math.round(perSecond * (releaseAt - pressAt) / 1000);
  const known = heard.filter((w) => vocab.has(w)).length;
  check('everything held was transcribed (word count against the clip)', heard.length >= 0.85 * expected,
    `${heard.length} words heard, ~${expected} spoken`);
  check('and it is the clip\'s words', heard.length && known / heard.length >= 0.85, `${known}/${heard.length} from the clip`);
  console.log(`transcript: ${(final?.data.text ?? '').slice(0, 400)}…`);
  const inOrca = await waitFor(async () => (await orcaItems()).find((i) => i.kind === 'message' && i.role === 'user'
    && words(i.text ?? '').length >= heard.length * 0.95 && (i.text ?? '').includes((final?.data.text ?? '').slice(0, 40))), 30000, 500);
  check('the whole message reached the chat in Orca', inOrca, inOrca && `${words(inOrca.text).length} words`);

  // The reply waited for the release, then played.
  const after = await waitFor(async () => (await sounds()).find((s) => s.at > releaseAt), 60000, 200);
  check('the held reply plays after the release', after, after && `${((after.at - releaseAt) / 1000).toFixed(1)}s after`);
  check('no console errors', errors.length === 0, errors.slice(0, 3).join(' | '));
} catch (error) {
  check('long hold: the run finished', false, String(error?.stack ?? error).split('\n').slice(0, 3).join(' | '));
} finally {
  const settled = await waitFor(idleAndEmpty, 180000, 1000).catch(() => null);
  console.log(`${settled ? 'the test chat is idle, nothing queued' : 'WARNING: the test chat is still working or has a queued message'}`);
  await page.goto('about:blank').catch(() => {});
  await browser.kill();
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
process.exit(failed.length ? 1 : 0);
