// Voice ID pressed on and off, seen from the page's own audio: run by test_voice_id_press.py.
//   node voice_id_press_e2e.mjs <door base> chromium|webkit
// Counts what the platform is asked for: microphones opened and closed, audio contexts, phrases started and cut short,
// voice sockets, and the microphone's frames on their way to the engine. All of it silent.
import { chromium, webkit } from 'playwright-core';
import { launchTestBrowser } from './test_browser.mjs';

const base = process.argv[2];
const phone = process.argv[3] === 'webkit';
const failed = [];
const check = (name, ok, detail = '') => {
  if (!ok) failed.push(name);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`);
};
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
async function wait(test, name, ms = 20000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { const value = await test(); if (value) return value; await sleep(50); }
  throw new Error(`waited ${ms} ms: ${name}`);
}
async function post(url, data, method = 'POST') {
  const response = await fetch(base + url, { method, headers: { Origin: base, 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
  if (!response.ok) throw new Error(`${url}: ${response.status} ${await response.text()}`);
  return response.json();
}
const LINES = ['The first line is here.', 'The second line is here.', 'The third line is here.', 'The fourth line is here.',
  'The fifth line is here.', 'The sixth line is here.', 'The seventh line is here.', 'The eighth line is here.'].join(' ');

await post('/api/voice-id', { enabled: false }, 'PUT');
const { sessionId: chat } = await post('/api/workspaces/start', { worktree: 'fx~fixture', agent: 'fixture', prompt: 'hello' });
const browser = await launchTestBrowser(phone ? webkit : chromium, { headless: true, args: phone ? [] : [
  '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'] });
const context = await browser.newContext({ viewport: { width: 1210, height: 834 },
  ...(phone ? { hasTouch: true, userAgent: `${'Mozilla/5.0 (iPad; CPU OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148'} FirePhone/1` }
    : { permissions: ['microphone'] }) });
await context.addInitScript((phone) => {
  localStorage.setItem('fire.home', 'fx');
  const seen = window.__seen = { opened: 0, closed: 0, contexts: 0, retired: 0, starts: 0, cut: 0, ended: 0 };
  const Native = window.AudioContext;
  // Fire's app lets its page start sound by itself (FireScreen.swift); a bare WebKit wants each context made in a press.
  // So the first press makes the contexts the page will ask for, and they are handed out as it does.
  const ready = [];
  if (phone) addEventListener('click', () => {
    for (let i = 0; i < 8; i += 1) for (const options of [undefined, { sampleRate: 16000 }]) {
      const made = new Native(options);
      void made.resume();
      ready.push(made);
    }
  }, { capture: true, once: true });
  window.AudioContext = function (options) {
    seen.contexts += 1;
    const at = ready.findIndex((made) => (options?.sampleRate ? made.sampleRate === options.sampleRate : made.sampleRate !== 16000));
    const ctx = at < 0 ? new Native(options) : ready.splice(at, 1)[0];
    const close = ctx.close.bind(ctx);
    ctx.close = () => { seen.retired += 1; return close(); };
    return ctx;
  };
  // The microphone is a silent stream of the page's own: no device is asked for, in either browser.
  const microphone = async () => {
    seen.opened += 1;
    const source = ready.pop() ?? new Native();
    const { stream } = source.createMediaStreamDestination();
    for (const track of stream.getTracks()) {
      const stop = track.stop.bind(track);
      track.stop = () => { seen.closed += 1; stop(); };
    }
    return stream;
  };
  if (window.MediaDevices) MediaDevices.prototype.getUserMedia = microphone;
  else Object.defineProperty(navigator, 'mediaDevices', { value: { getUserMedia: microphone } });
  const start = AudioBufferSourceNode.prototype.start, stop = AudioBufferSourceNode.prototype.stop;
  AudioBufferSourceNode.prototype.start = function (...rest) {
    if ((this.buffer?.duration ?? 0) > 1) {
      seen.starts += 1;
      this.addEventListener('ended', () => { this.__over = true; seen.ended += 1; });
    }
    return start.apply(this, rest);
  };
  AudioBufferSourceNode.prototype.stop = function (...rest) {
    if ((this.buffer?.duration ?? 0) > 1 && !this.__over) seen.cut += 1;
    return stop.apply(this, rest);
  };
}, phone);
const page = await context.newPage();
const sockets = [], sent = [], frames = [];
page.on('websocket', (ws) => {
  if (!ws.url().includes('/api/ws')) return;
  sockets.push(ws.url());
  ws.on('framesent', (f) => { try { if (JSON.parse(f.payload).event === 'media') sent.push(Date.now()); } catch {} });
  ws.on('framereceived', (f) => { try { const d = JSON.parse(f.payload); delete d.audio; frames.push(d); } catch {} });
});
const seen = () => page.evaluate(() => ({ ...window.__seen }));
const button = page.locator('.se-voice-id-dock-toggle:not(.fm-voice-output-mute)').first();
const pressed = async () => (await button.getAttribute('aria-pressed')) === 'true';
const inForce = () => frames.filter((f) => f.event === 'state').at(-1)?.voice_id_active;
const press = async (on) => {
  await button.click();
  await wait(async () => (await pressed()) === on && inForce() === on, `Voice ID ${on ? 'on' : 'off'}, in the button and in the engine`);
};
const phrases = () => frames.filter((f) => f.event === 'media' || f.event === 'media_start').length;
/** One reply, with what happens during it; then how much of it was heard, and what the platform was asked for. */
async function reply(name, during) {
  const before = await seen(), sentBefore = phrases(), socketsBefore = sockets.length;
  await post('/api/turn', { text: LINES });
  await wait(async () => (await seen()).starts >= before.starts + 2, `${name}: the second phrase`);
  await during();
  await wait(async () => { const now = await seen(); const said = phrases() - sentBefore; return said >= 9 && now.ended - before.ended >= said; }, `${name}: all of it`, 25000).catch(() => {});
  const now = await seen(), said = phrases() - sentBefore;
  const d = (key) => now[key] - before[key];
  const facts = { sent: said, started: d('starts'), whole: d('ended') - d('cut'), cut: d('cut'), microphones: d('opened'), contexts: d('contexts'),
    sockets: sockets.length - socketsBefore };
  console.log(`     ${name}: ${JSON.stringify(facts)}`);
  return facts;
}
const untouched = (f) => f.cut === 0 && f.microphones === 0 && f.contexts === 0 && f.sockets === 0;

try {
  await page.goto(base);
  await page.locator(`[data-session-id="${chat}"]`).first().click();
  await page.locator('.se-voice-orb').first().click();
  await wait(() => frames.some((f) => f.event === 'voice_id'), 'the conversation opens');
  await wait(() => sent.length > 20, 'the microphone is heard');
  await wait(() => button.isEnabled(), 'the ID button');

  const plain = await reply('no press', async () => {});
  check('a reply is heard whole', plain.sent >= 9 && plain.started === plain.sent && plain.whole === plain.sent && untouched(plain));

  const during = await reply('pressed on, then off, during a reply', async () => { await press(true); await sleep(1500); await press(false); });
  check('the reply goes on to its end, each phrase once', during.started === during.sent && during.whole === during.sent && during.sent === plain.sent);
  check('no connection, microphone or audio context was replaced', untouched(during));

  const rest = await seen(), at = sockets.length, from = Date.now();
  await press(true);
  await sleep(1500);
  const after = await seen(), gap = Math.max(...sent.filter((t) => t >= from).map((t, i, all) => (i ? t - all[i - 1] : 0)));
  check('pressed while listening: the microphone stays, its frames keep coming',
    after.opened === rest.opened && after.closed === rest.closed && sockets.length === at && gap < 400, `longest gap ${gap} ms`);
  check('and Voice ID is in force', inForce() === true);

  const next = await reply('the next reply, with Voice ID on', async () => {});
  check('the next reply is heard whole', next.started === next.sent && next.whole === next.sent && next.sent === plain.sent && untouched(next));
} catch (error) {
  check(String(error?.message ?? error), false);
} finally {
  await browser.kill();
}
process.exit(failed.length ? 1 : 0);
