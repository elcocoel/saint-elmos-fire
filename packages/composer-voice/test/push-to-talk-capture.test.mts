// Push to Talk: every frame of a hold reaches the engine, and a press stops the reply.
//
// A long hold spoken over a playing reply is kept whole. While this conversation holds the playback floor, frames sent
// to barge analysis only would lose most of the hold: it forwards a burst and its pre-roll and drops the rest. The engine half (the release cut
// mid-word) is engine/tests/test_push_to_talk_capture.py.
//
// The REAL session, mic bus, route and dispatch authorities and playback authority run here; only the platform is
// fake (as voice-web/test/transport-recovery.test.mjs).
import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';

type Sent = { event: string; [key: string]: unknown };

const sockets: FakeWebSocket[] = [];
class FakeWebSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSED = 3;
  readyState = FakeWebSocket.CONNECTING;
  bufferedAmount = 0;
  sent: Sent[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((m: { data: string }) => void) | null = null;
  onclose: ((e: unknown) => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(readonly url: string, readonly protocols?: unknown) {
    sockets.push(this);
    queueMicrotask(() => {
      if (this.readyState !== FakeWebSocket.CONNECTING) return;
      this.readyState = FakeWebSocket.OPEN;
      this.onopen?.();
    });
  }
  send(raw: string) {
    const message = JSON.parse(raw) as Sent;
    this.sent.push(message);
    if (message.event === 'dispatch') this.deliver({ event: 'dispatch_state', mode: message.mode });
  }
  close() { this.readyState = FakeWebSocket.CLOSED; }
  deliver(payload: Record<string, unknown>) { this.onmessage?.({ data: JSON.stringify(payload) }); }
  media() { return this.sent.filter((m) => m.event === 'media'); }
  stops() { return this.sent.filter((m) => m.event === 'stop' && m.target === 'playback'); }
}

type FakeSource = { playing: boolean; onended: (() => void) | null };
const processors: { onaudioprocess: ((e: unknown) => void) | null }[] = [];
const sources: FakeSource[] = [];
class FakeContext extends EventTarget {
  state = 'running';
  sampleRate = 16_000;
  currentTime = 0;
  destination = {};
  audioWorklet = { addModule: async () => { throw new Error('no worklet in test'); } };
  async resume() {}
  async close() { this.state = 'closed'; }
  async decodeAudioData() { return { duration: 5 }; }
  createMediaStreamSource() { return { connect() {} }; }
  createScriptProcessor() {
    const node = { onaudioprocess: null, connect() {}, disconnect() {} };
    processors.push(node);
    return node;
  }
  createBufferSource() {
    const source = {
      buffer: null, onended: null, playing: false, connect() {},
      start() { this.playing = true; },
      stop() { this.playing = false; },
    };
    sources.push(source);
    return source;
  }
  createGain() {
    return { gain: { value: 1, cancelScheduledValues() {}, setTargetAtTime() {}, setValueAtTime() {}, linearRampToValueAtTime() {} }, connect() {}, disconnect() {} };
  }
}

const mediaDevices = new (class extends EventTarget {
  async getUserMedia() {
    const track = new (class extends EventTarget { readyState = 'live'; muted = false; stop() { this.readyState = 'ended'; } })();
    return { getTracks: () => [track] };
  }
})();

Object.assign(globalThis, {
  window: { AudioContext: FakeContext, addEventListener() {}, removeEventListener() {} },
  WebSocket: FakeWebSocket,
  AudioWorkletNode: class { constructor() { throw new Error('no worklet in test'); } },
  fetch: async () => ({ ok: true, json: async () => ({ capture: {} }) }),
});
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { mediaDevices } });
console.info = () => {};
console.warn = () => {};
console.debug = () => {};

const { createAudioSession } = await import('../lift/src/shared/voice-web/conversation-session.ts');

const settle = async () => { for (let i = 0; i < 60; i += 1) await Promise.resolve(); };
const latest = () => sockets[sockets.length - 1];
/** One mic frame of a person speaking loudly (well over the barge gate). */
function speak(frames: number) {
  for (let i = 0; i < frames; i += 1) {
    const node = processors.findLast((p) => p.onaudioprocess);
    node?.onaudioprocess?.({ inputBuffer: { getChannelData: () => new Float32Array(512).fill(0.5) } });
  }
}
const reply = () => latest().deliver({ event: 'media', audio: Buffer.from([1, 2, 3]).toString('base64') });

let conversations = 0;
async function pushToTalkSession(t: TestContext) {
  try { t.mock.timers.enable({ apis: ['setTimeout'] }); } catch { /* already enabled */ }
  const key = `agent::ptt-${++conversations}`;
  const session = createAudioSession(
    `ws://voice.test/ws?conversation_id=ses-${conversations}`,
    key,
    () => key,
    { isFocused: () => true },
    { getToken: async () => 'token', credentialWake: { listen: () => () => {}, hidden: () => false } },
  );
  t.after(() => session.stop()); // a failed check must not leave a reply playing into the next test
  await session.start({ voiceMode: 'push-to-talk' });
  await settle();
  return { session, socket: latest() };
}

test('a press over a playing reply stops it, and every held frame reaches the engine', async (t) => {
  const { session, socket } = await pushToTalkSession(t);
  reply();
  await settle();
  assert.ok(sources.at(-1)?.playing, 'a reply is playing');

  assert.equal(await session.attachMic(), true); // the press
  assert.equal(sources.at(-1)?.playing, false, 'the press stopped the reply');
  assert.deepEqual(socket.stops().map((s) => s.source), ['barge'], 'and told the engine, once');

  const held = 40 * 31; // ~40 s of 32 ms frames
  speak(held / 2);
  reply(); // a new reply arrives during the hold
  await settle();
  speak(held / 2);
  assert.equal(socket.media().length, held, 'a held frame was dropped');
  assert.ok(!sources.some((s) => s.playing), 'a reply spoke over the hold');

  const flushed = session.detachMic(); // the release
  assert.equal(socket.sent.at(-1)?.event, 'flush');
  void flushed;
});

test('a hold with no reply sends every frame, quiet ones included', async (t) => {
  const { session, socket } = await pushToTalkSession(t);
  await session.attachMic();
  speak(25);
  for (let i = 0; i < 10; i += 1) {
    processors.findLast((p) => p.onaudioprocess)?.onaudioprocess?.({ inputBuffer: { getChannelData: () => new Float32Array(512) } });
  }
  speak(25);
  assert.equal(socket.media().length, 60);
  assert.equal(socket.stops().length, 0, 'nothing was playing, so nothing was stopped');
});

test('Conversation mode stops a reply when the detector confirms sustained speech over it', async (t) => {
  try { t.mock.timers.enable({ apis: ['setTimeout'] }); } catch { /* already enabled */ }
  const key = `agent::conv-${++conversations}`;
  const session = createAudioSession(
    `ws://voice.test/ws?conversation_id=conv-${conversations}`, key, () => key, { isFocused: () => true },
    { getToken: async () => 'token', credentialWake: { listen: () => () => {}, hidden: () => false } },
  );
  t.after(() => session.stop());
  await session.start({ voiceMode: 'conversation' });
  await settle();
  await session.attachMic();
  reply();
  await settle();
  assert.ok(sources.at(-1)?.playing, 'a reply is playing');
  speak(5); // under the barge gate's sustained-frame count
  assert.equal(latest().media().length, 0);
  speak(12);
  assert.ok(latest().media().length > 0, 'the engine heard the interruption');
  assert.ok(sources.at(-1)?.playing, 'loudness alone only ducks the reply');
  latest().deliver({ event: 'speech_start' });
  assert.equal(sources.at(-1)?.playing, false, 'talking over the reply stopped playback');
  assert.deepEqual(latest().stops().map((stop) => stop.source), ['barge']);
});
