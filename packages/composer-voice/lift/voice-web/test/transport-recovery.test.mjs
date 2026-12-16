import assert from 'node:assert/strict';
import test from 'node:test';

/**
 * Transport recovery — an unexpectedly dropped voice socket is redialled by the
 * session that owns it, and the session stays the same session.
 *
 * Reproduced in real Chromium on 2026-09-18: after a 1006 the session released
 * the shared microphone, reported closed, and opened no second socket; the door
 * then dropped its speak target. A Voice Box switch "fixed" it by rebuilding.
 *
 * Everything below runs the REAL session, mic bus, route authority and dispatch
 * authority. Only the platform is fake, and time is the runner's mock clock so
 * nothing here can hang it.
 */

const sockets = [];
let refuseConnections = false;
let constructorThrows = false;

class FakeWebSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSED = 3;
  readyState = FakeWebSocket.CONNECTING;
  bufferedAmount = 0;
  sent = [];
  constructor(url, protocols) {
    if (constructorThrows) throw new SyntaxError('the platform refused to construct a socket');
    this.url = url;
    this.protocols = protocols;
    sockets.push(this);
    const refused = refuseConnections;
    queueMicrotask(() => {
      if (this.readyState !== FakeWebSocket.CONNECTING) return;
      if (refused) {
        this.readyState = FakeWebSocket.CLOSED;
        this.onerror?.();
        this.onclose?.({ code: 1006, reason: '', wasClean: false });
        return;
      }
      this.readyState = FakeWebSocket.OPEN;
      this.onopen?.();
    });
  }
  send(raw) {
    const message = JSON.parse(raw);
    this.sent.push(message);
    // The engine's posture receipt — without it capture never transmits.
    if (message.event === 'dispatch') this.deliver({ event: 'dispatch_state', mode: message.mode });
  }
  close() { this.readyState = FakeWebSocket.CLOSED; }
  deliver(payload) { this.onmessage?.({ data: JSON.stringify(payload) }); }
  /** The network took the socket away; this side never asked. */
  dropped(code = 1006, reason = '') {
    this.readyState = FakeWebSocket.CLOSED;
    this.onclose?.({ code, reason, wasClean: false });
  }
  events() { return this.sent.map((m) => m.event); }
  media() { return this.sent.filter((m) => m.event === 'media'); }
}

const processors = [];
const sources = [];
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
    const source = { buffer: null, onended: null, playing: false, connect() {}, start() { this.playing = true; }, stop() { this.playing = false; } };
    sources.push(source);
    return source;
  }
  createGain() {
    return { gain: { value: 1, cancelScheduledValues() {}, setTargetAtTime() {}, setValueAtTime() {}, linearRampToValueAtTime() {} }, connect() {} };
  }
}

let microphonesOpened = 0;
const openTracks = new Set();
const mediaDevices = new (class extends EventTarget {
  async getUserMedia() {
    microphonesOpened += 1;
    const track = new (class extends EventTarget {
      readyState = 'live';
      muted = false;
      stop() { this.readyState = 'ended'; openTracks.delete(this); }
    })();
    openTracks.add(track);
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

const { createAudioSession } = await import('../src/conversation-session.ts');
const bus = await import('../src/mic-bus.ts');

const settle = async () => { for (let i = 0; i < 60; i += 1) await Promise.resolve(); };
const latest = () => sockets[sockets.length - 1];
function driveFrame(value) {
  const node = processors.findLast((p) => p.onaudioprocess);
  node?.onaudioprocess({ inputBuffer: { getChannelData: () => new Float32Array(512).fill(value) } });
}
const firstSample = (message) => {
  const bytes = Buffer.from(message.audio, 'base64');
  return new Float32Array(bytes.buffer, bytes.byteOffset, 1)[0];
};
const near = (a, b) => Math.abs(a - b) < 1e-6;

/** Every timer armed and not yet fired or cleared — so "nothing is left
 *  scheduled" is a count, read through the runner's own mock clock. */
const scheduled = new Set();
function countTimers() {
  const arm = globalThis.setTimeout;
  const disarm = globalThis.clearTimeout;
  globalThis.setTimeout = (fn, ms, ...rest) => {
    const handle = arm(() => { scheduled.delete(handle); fn(); }, ms, ...rest);
    scheduled.add(handle);
    return handle;
  };
  globalThis.clearTimeout = (handle) => { scheduled.delete(handle); disarm(handle); };
}

let conversations = 0;
/**
 * `target` is the dial target under test. The default is what a door passes: a
 * RESOLVER over the one id the binding keeps current (`at.id`), refusing a
 * redial while that id is still a placeholder.
 */
async function liveSession(t, { recoverTransport = true, mintGate, id, target } = {}) {
  // Once per test: resetting the clock would erase a pending redial.
  try {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    scheduled.clear();
    countTimers();
  } catch { /* already enabled */ }
  refuseConnections = false;
  constructorThrows = false;
  const key = `agent::conversation-${++conversations}`;
  const at = { id: id ?? `ses:${conversations}` };
  const urlFor = (conversationId) => `ws://voice.test/ws?conversation_id=${encodeURIComponent(conversationId)}`;
  const resolver = (dial) => (dial === 'redial' && at.id.startsWith('new:') ? null : urlFor(at.id));
  const seen = { closes: [], restored: 0, errors: [], tokens: [] };
  const session = createAudioSession(
    target === 'string' ? urlFor(at.id) : resolver,
    key,
    () => key,
    {
      onClose: (o) => seen.closes.push(o),
      onTransportRestored: () => { seen.restored += 1; },
      onError: (e) => seen.errors.push(e),
      isFocused: () => true,
    },
    {
      getToken: async (o) => {
        seen.tokens.push(o ?? null);
        // Only a RE-mint may be parked; the opening mint always answers.
        if (seen.tokens.length > 1) await mintGate?.();
        return `token-${seen.tokens.length}`;
      },
      credentialWake: { listen: () => () => {}, hidden: () => false },
      recoverTransport,
    },
  );
  await session.start({ voiceMode: 'conversation' });
  await settle();
  return { session, seen, key, at, first: latest() };
}
const dialled = (socket) => new URL(socket.url).searchParams.get('conversation_id');
async function advance(t, ms) {
  t.mock.timers.tick(ms);
  await settle();
}
function assertReleased() {
  assert.equal(bus.isMicRunning(), false, 'the shared microphone is released');
  assert.equal(openTracks.size, 0, 'no capture track is left open');
}

test('WITHOUT the opt-in, an unexpected close is exactly the contract it always was', async (t) => {
  const { seen, first } = await liveSession(t, { recoverTransport: false });
  first.dropped(1006);
  await advance(t, 120_000);
  assert.deepEqual(seen.closes, [{ deliberate: false, code: 1006, reason: undefined }]);
  assert.equal(latest(), first, 'no redial');
  assertReleased();
});

test('a dropped socket is redialled: same session, same microphone, same lease, a NEW credential', async (t) => {
  const { session, seen, first } = await liveSession(t);
  assert.equal(await session.attachMic(), true);
  driveFrame(0.25);
  assert.equal(first.media().length, 1);
  const microphonesBefore = microphonesOpened;

  first.dropped(1006);
  await settle();
  assert.deepEqual(seen.closes, [{ deliberate: false, code: 1006, reason: undefined, recovery: 'redialling' }]);
  assert.equal(bus.isMicRunning(), true, 'a transport blip does not tear the microphone down');

  await advance(t, 500);
  const second = latest();
  assert.notEqual(second, first, 'one redial');
  assert.deepEqual(seen.tokens.at(-1), { skipCache: true }, 'through the credential path, freshly minted');
  assert.deepEqual(second.protocols, ['bearer', `token-${seen.tokens.length}`]);
  assert.ok(second.events().includes('dispatch'), 'posture replayed on the new socket');
  assert.equal(second.events().at(-1), 'start');
  assert.equal(seen.restored, 1);
  assert.equal(seen.closes.length, 1, 'restoration is not a close');

  driveFrame(0.5);
  assert.equal(second.media().length, 1, 'the route lease survived — no re-attach was needed');
  assert.equal(microphonesOpened, microphonesBefore, 'and no second getUserMedia');
  session.stop();
  assertReleased();
});

test('INVARIANT 3 — audio captured across the outage is DROPPED: no backlog, no pre-roll replay', async (t) => {
  const { session, key, first } = await liveSession(t);
  await session.attachMic();
  const BEFORE = 0.111;
  for (let i = 0; i < 25; i += 1) driveFrame(BEFORE); // fills the barge pre-roll
  first.dropped(1006);
  await settle();
  const DURING = 0.222;
  for (let i = 0; i < 40; i += 1) driveFrame(DURING);
  await advance(t, 500);
  const second = latest();
  assert.equal(second.media().length, 0, 'nothing was buffered and flushed on reconnect');

  // The reply starts playing on the new socket, so THIS conversation holds the
  // floor — and the operator barges. A barge ships the pre-roll: the one place
  // pre-outage audio could still have come back from.
  second.deliver({ event: 'media', audio: Buffer.from([1, 2, 3]).toString('base64') });
  await settle();
  assert.ok(sources.at(-1)?.playing, `${key} is audible`);
  const AFTER = 0.9;
  for (let i = 0; i < 12; i += 1) driveFrame(AFTER);
  const replayed = second.media().map(firstSample);
  assert.ok(replayed.length > 0, 'the barge shipped its onset');
  assert.ok(replayed.every((v) => near(v, AFTER)), `only post-recovery audio was sent, got ${[...new Set(replayed)]}`);
  session.stop();
  assertReleased();
});

test('INVARIANT 1 + 4 — Stop during an outage ends it: the pending redial, a mid-flight mint and a late socket are all inert', async (t) => {
  const { session, seen, first } = await liveSession(t);
  first.dropped(1006);
  await settle();
  session.stop();
  assert.deepEqual(seen.closes.at(-1), { deliberate: true });
  await advance(t, 120_000);
  assert.equal(latest(), first, 'no socket after Stop');
  assert.equal(seen.restored, 0);
  assertReleased();

  // Stop landing while the redial's credential is still being minted.
  let release;
  const parked = new Promise((resolve) => { release = resolve; });
  const b = await liveSession(t, { mintGate: () => parked });
  const socket = latest();
  socket.dropped(1006);
  await settle();
  t.mock.timers.tick(500); // the redial is now awaiting its token
  await settle();
  b.session.stop();
  release();
  await advance(t, 120_000);
  assert.equal(latest(), socket, 'the mint that outlived Stop dials nothing');
  assert.equal(b.seen.restored, 0, 'a stopped session is never restored');
  assert.deepEqual(b.seen.closes.at(-1), { deliberate: true });
  assertReleased();
});

test('INVARIANT 2 — a selection that moved during the outage stays moved: the redialled socket hears nothing', async (t) => {
  const a = await liveSession(t);
  await a.session.attachMic();
  a.first.dropped(1006);
  await settle();

  // The operator selects another conversation mid-outage; the runtime detaches
  // A exactly as it would on a live socket and routes B.
  a.session.abortMic();
  const b = await liveSession(t);
  await b.session.attachMic();

  await advance(t, 500);
  const redialled = sockets.find((s) => s !== a.first && s.url === a.first.url);
  assert.ok(redialled, 'A still reconnects — it stays warm, as it was');
  driveFrame(0.7);
  assert.equal(redialled.media().length, 0, 'never the previous conversation');
  assert.equal(b.first.media().length, 1, 'only the selected one');
  a.session.stop();
  b.session.stop();
  assertReleased();
});

test('closes the far side CHOSE are never redialled', async (t) => {
  for (const code of [1000, 1005, 1008]) {
    const { seen, first } = await liveSession(t);
    first.dropped(code, code === 1000 ? 'superseded' : '');
    await advance(t, 120_000);
    assert.equal(latest(), first, `${code}: no redial`);
    assert.equal(seen.closes.length, 1);
    assert.equal(seen.closes[0].recovery, undefined, `${code}: an ordinary close`);
    assertReleased();
  }
});

test('INVARIANT 5 + 6 — the redial is bounded, and giving up is ONE transport report that releases everything', async (t) => {
  const { seen, first } = await liveSession(t);
  refuseConnections = true;
  first.dropped(1006);
  await settle();
  for (let i = 0; i < 12; i += 1) await advance(t, 15_000);
  assert.equal(sockets.length - sockets.indexOf(first) - 1, 5, 'five attempts, then it stops');
  assert.deepEqual(seen.closes.map((c) => c.recovery), ['redialling', 'abandoned']);
  assert.deepEqual(
    seen.closes.at(-1),
    { deliberate: false, code: 1006, reason: undefined, recovery: 'abandoned' },
    'still a transport observation — never an error, never a turn outcome',
  );
  assert.deepEqual(seen.errors, [], 'a lost wire is not reported as a session failure');
  assert.equal(seen.restored, 0);
  const attempts = sockets.length;
  await advance(t, 600_000);
  assert.equal(sockets.length, attempts, 'nothing left scheduled');
  assertReleased();
});

test('a second outage after a recovery is a new outage with a full budget', async (t) => {
  const { session, seen, first } = await liveSession(t);
  first.dropped(1006);
  await advance(t, 500);
  latest().dropped(1011);
  await advance(t, 500);
  assert.equal(seen.restored, 2);
  assert.deepEqual(seen.closes.map((c) => [c.code, c.recovery]), [[1006, 'redialling'], [1011, 'redialling']]);
  session.stop();
  assertReleased();
});

// ── verification round (F1, F3, F5) ─────────────────────────────────────────

test('F1 — a redial dials the conversation the session is on NOW, never the id it was built with', async (t) => {
  // Born on a placeholder, exactly as every fresh conversation is.
  const { session, seen, at, first } = await liveSession(t, { id: 'new:placeholder' });
  assert.equal(dialled(first), 'new:placeholder');
  // The engine announces the canonical id; the binding re-keys and KEEPS this
  // session object. Dialling the placeholder again would make the engine mint a
  // brand-new conversation and the operator would be speaking into it.
  at.id = 'ses:canonical-A';
  first.dropped(1006);
  await advance(t, 500);
  assert.notEqual(latest(), first, 'redialled');
  assert.equal(dialled(latest()), 'ses:canonical-A');
  assert.equal(seen.restored, 1);
  session.stop();
  assertReleased();
});

test('F1 — FAIL CLOSED: a session still on a placeholder is never redialled; the close is reported as it always was', async (t) => {
  const { seen, first } = await liveSession(t, { id: 'new:never-announced' });
  first.dropped(1006);
  await advance(t, 120_000);
  assert.equal(latest(), first, 'no socket is dialled at a placeholder');
  assert.deepEqual(seen.closes, [{ deliberate: false, code: 1006, reason: undefined }], 'the base contract, no recovery phase');
  assertReleased();
});

test('F1 — a STRING target can never name the current conversation, so it is never redialled even when asked', async (t) => {
  const { seen, first } = await liveSession(t, { target: 'string' });
  first.dropped(1006);
  await advance(t, 120_000);
  assert.equal(latest(), first);
  assert.deepEqual(seen.closes, [{ deliberate: false, code: 1006, reason: undefined }]);
  assertReleased();
});

test('F1 — a conversation the binding can no longer name mid-outage is abandoned WITHOUT a dial', async (t) => {
  const { seen, at, first } = await liveSession(t);
  first.dropped(1006);
  await settle();
  at.id = 'new:regressed';
  await advance(t, 500);
  assert.equal(latest(), first, 'nothing was dialled');
  assert.deepEqual(seen.closes.map((c) => c.recovery), ['redialling', 'abandoned']);
  assertReleased();
});

test('F5 — a socket constructor that THROWS is a failed attempt: the bounded list still ends, and the mic is released', async (t) => {
  const { seen, first } = await liveSession(t);
  first.dropped(1006);
  await settle();
  constructorThrows = true;
  for (let i = 0; i < 12; i += 1) await advance(t, 15_000);
  assert.equal(latest(), first, 'no socket was ever constructed');
  assert.deepEqual(seen.closes.map((c) => c.recovery), ['redialling', 'abandoned'], 'not stranded in `redialling`');
  assert.equal(seen.tokens.length, 1 + 5, 'five attempts, each minted, then it stopped');
  assert.equal(scheduled.size, 0, 'nothing left scheduled');
  assertReleased();
});

test('INVARIANT 5 — Stop during an outage leaves NO timer scheduled (kills: stop() without cancelRedial)', async (t) => {
  const { session, first } = await liveSession(t);
  first.dropped(1006);
  await settle();
  assert.ok(scheduled.size >= 1, 'a redial is pending');
  session.stop();
  assert.equal(scheduled.size, 0, 'Stop cleared it — not merely made it inert');
  assertReleased();
});

test('a latched credential verdict is never redialled (kills: the redial gate without !credentialLost)', async (t) => {
  const { seen, first } = await liveSession(t);
  first.deliver({ event: 'credential_rejected', code: 'credential_subject_changed' });
  await settle();
  assert.equal(seen.errors.length, 1, 'the verdict about the person was reported');
  first.dropped(1006);
  await advance(t, 120_000);
  assert.equal(latest(), first, 'a session that may not capture again is not reconnected');
  assert.deepEqual(seen.closes, [{ deliberate: false, code: 1006, reason: undefined }]);
  assertReleased();
});
