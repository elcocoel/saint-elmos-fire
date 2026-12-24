// The first words: the surface says Listening from the press on, and the engine is ready up to a second later. What the
// microphone hears in between goes to the engine first, whole and in order, and never after a stop, a cancel, a
// mute, in another mode or in another chat.
//
// The REAL session, mic bus and authorities run here; only the platform is fake (as push-to-talk-capture.test.mts), with
// an engine that answers when the test says so. The whole page with the real engine: apps/fire/tests/e2e/test_first_words.py.
import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';

type Sent = { event: string; [key: string]: unknown };

const sockets: FakeWebSocket[] = [];
/** An engine still getting ready: the socket is open, its answer waits for `ready()`. */
let held = true;
class FakeWebSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSED = 3;
  readyState = FakeWebSocket.CONNECTING;
  bufferedAmount = 0;
  sent: Sent[] = [];
  mode = '';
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
    if (message.event === 'dispatch') { this.mode = String(message.mode); if (!held) this.ready(); }
  }
  /** The engine is ready: it answers the mode it was asked for. */
  ready() { this.deliver({ event: 'dispatch_state', mode: this.mode }); }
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
/** Microphone frames, each with its own level (`from`, `from + 1`, …), so what arrives says which and in what order. */
const LEVEL = 1 / 4096;
function speak(from: number, to: number) {
  for (let n = from; n <= to; n += 1) {
    processors.findLast((p) => p.onaudioprocess)?.onaudioprocess?.({ inputBuffer: { getChannelData: () => new Float32Array(512).fill((n + 1000) * LEVEL) } });
  }
}
/** Which frames the engine got, in order. */
const heard = (socket: FakeWebSocket) => socket.media().map((m) => {
  const bytes = Buffer.from(String(m.audio), 'base64');
  return Math.round(bytes.readFloatLE(0) / LEVEL) - 1000;
});
const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);


let conversations = 0;
/** The page may hear: its window is in front and it holds the engine's microphone lease. */
let focused = true;
type Options = { mode?: 'conversation' | 'dictation' | 'push-to-talk'; keep?: boolean; token?: () => Promise<string> };
function open(t: TestContext, { mode = 'conversation', keep = true, token = async () => 'token' }: Options = {}) {
  held = true;
  focused = true;
  try { t.mock.timers.enable({ apis: ['setTimeout'] }); } catch { /* already enabled */ }
  const key = `agent::first-${++conversations}`;
  const session = createAudioSession(
    `ws://voice.test/ws?conversation_id=first-${conversations}`, key, () => key, { isFocused: () => true },
    { getToken: token, credentialWake: { listen: () => () => {}, hidden: () => false } },
  );
  t.after(() => { session.setMicMuted(false); session.stop(); });
  return { session, started: session.start({ voiceMode: mode, keepFirstWords: keep ? () => focused : undefined }) };
}
/** Pressed, the microphone open, the engine not ready: frames 1 to 20 are spoken. */
async function pressed(t: TestContext, options: Options = {}) {
  const { session, started } = open(t, options);
  await started;
  const attached = session.attachMic();
  await settle();
  const socket = latest()!;
  speak(1, 20);
  assert.deepEqual(heard(socket), [], 'nothing leaves before the engine has answered');
  return { session, socket, attached };
}

for (const mode of ['conversation', 'dictation'] as const) {
  test(`${mode}: what is said before the engine is ready arrives whole and in order, once`, async (t) => {
    const { socket, attached } = await pressed(t, { mode });
    socket.ready();
    assert.equal(await attached, true);
    speak(21, 40);
    assert.deepEqual(heard(socket), range(1, 40));
  });
}

test('what is said before there is a line at all arrives too', async (t) => {
  let give!: (token: string) => void;
  const { session, started } = open(t, { token: () => new Promise((resolve) => { give = resolve; }) });
  await settle();
  speak(1, 10);
  give('token');
  await started;
  const attached = session.attachMic();
  await settle();
  speak(11, 20);
  latest()!.ready();
  await attached;
  speak(21, 25);
  assert.deepEqual(heard(latest()!), range(1, 25));
});

test('an engine that answered before the mic was attached: the words still go, first', async (t) => {
  const { session, started } = open(t);
  await started;
  await settle();
  speak(1, 5);
  latest()!.ready();
  speak(6, 10);
  assert.deepEqual(heard(latest()!), [], 'not before the page has attached it');
  assert.equal(await session.attachMic(), true);
  speak(11, 12);
  assert.deepEqual(heard(latest()!), range(1, 12));
});

test('there is a limit: 1000 frames, 32 seconds, the oldest go', async (t) => {
  const { socket, attached } = await pressed(t);
  speak(21, 1500);
  socket.ready();
  await attached;
  assert.deepEqual(heard(socket), range(501, 1500));
});

test('voice off drops them', async (t) => {
  const { session, socket, attached } = await pressed(t);
  session.stop();
  socket.ready();
  assert.equal(await attached, false);
  assert.deepEqual(heard(socket), []);
});

test('voice off before the line opened drops them: the next press starts empty', async (t) => {
  let give!: (token: string) => void;
  const { session, started } = open(t, { token: () => new Promise((resolve) => { give = resolve; }) });
  void Promise.resolve(started).catch(() => {});
  await settle();
  speak(1, 10);
  session.stop();
  give('token');
  await settle();
  const again = session.start({ voiceMode: 'conversation', keepFirstWords: () => true });
  await settle();
  give('token');
  await again;
  const attached = session.attachMic();
  await settle();
  speak(11, 15);
  latest()!.ready();
  await attached;
  assert.deepEqual(heard(latest()!), range(11, 15));
});

test('a cancel (another chat, a lost focus) drops them', async (t) => {
  const { session, socket, attached } = await pressed(t);
  session.abortMic();
  socket.ready();
  await settle();
  assert.deepEqual(heard(socket), []);
  void attached;
});

test('another chat that takes the microphone never gets them, nor does the first chat get its words', async (t) => {
  const first = await pressed(t);
  const second = open(t);
  await second.started;
  const attached = second.session.attachMic();
  await settle();
  const other = latest()!;
  speak(21, 30);
  other.ready();
  await attached;
  first.socket.ready();
  assert.deepEqual(heard(other), range(21, 30));
  assert.ok(heard(first.socket).every((n) => n <= 20), 'said to the other chat');
});

test('a mute drops them, and nothing is heard until the voice is unmuted', async (t) => {
  const { session, socket, attached } = await pressed(t);
  session.setMicMuted(true);
  speak(21, 30);
  session.setMicMuted(false);
  speak(31, 35);
  socket.ready();
  await attached;
  assert.deepEqual(heard(socket), range(31, 35));
});

test('another mode drops them: said to a conversation, never dictated or sent by a hold', async (t) => {
  for (const mode of ['dictation', 'push-to-talk'] as const) {
    const { session, socket } = await pressed(t);
    session.setVoiceMode(mode);
    speak(21, 25);
    socket.ready();
    await settle();
    assert.deepEqual(heard(socket).filter((n) => n <= 20), [], mode);
    session.stop();
  }
});

test('Push to Talk keeps nothing', async (t) => {
  const { socket, attached } = await pressed(t, { mode: 'push-to-talk' });
  socket.ready();
  await attached;
  speak(21, 25);
  assert.deepEqual(heard(socket), range(21, 25));
});

test('a line lost before it was ready drops them', async (t) => {
  const { session, socket } = await pressed(t);
  socket.readyState = FakeWebSocket.CLOSED;
  socket.onclose?.({ code: 1006, reason: '', wasClean: false });
  t.mock.timers.tick(30_000);
  await settle();
  t.mock.timers.tick(30_000);
  await settle();
  latest()!.ready();
  await settle();
  assert.deepEqual(heard(socket), []);
  assert.deepEqual(heard(latest()!), [], 'nor on the next line');
  void session;
});

test('an engine that takes longer than ten seconds still gets them, up to the limit', async (t) => {
  const { socket, attached } = await pressed(t);
  t.mock.timers.tick(10_000);
  assert.equal(await attached, false);
  speak(21, 30);
  socket.ready();
  speak(31, 32);
  assert.deepEqual(heard(socket), range(1, 32));
});

test('a press in a window that may not hear yet: its words are kept from the moment it may', async (t) => {
  let give!: (token: string) => void;
  const opening = open(t, { token: () => new Promise((resolve) => { give = resolve; }) });
  focused = false;
  await settle();
  speak(1, 10); // another window is still finishing its message with the same microphone
  focused = true;
  await opening.session.attachMic(); // what the page does as its focus comes
  speak(11, 20);
  give('token');
  await opening.started;
  const attached = opening.session.attachMic();
  await settle();
  latest()!.ready();
  await attached;
  assert.deepEqual(heard(latest()!), range(11, 20));
});

test('a surface that did not ask for it keeps nothing', async (t) => {
  const { socket, attached } = await pressed(t, { keep: false });
  socket.ready();
  await attached;
  assert.deepEqual(heard(socket), []);
});
