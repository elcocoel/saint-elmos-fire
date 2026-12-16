import assert from 'node:assert/strict';
import test from 'node:test';

/**
 * Capture recovery — the shared microphone survives the platform ending it.
 *
 * A removed input device ends the track; a route change suspends the context.
 * Reproduced in real Chromium on 2026-09-18: the graph kept existing, so
 * `ensureMicStarted` kept reusing it, and every conversation streamed silence
 * until a Voice Box switch forced a rebuild by changing the pipeline.
 *
 * The platform below is a fake with the REAL shapes that matter: tracks and
 * contexts are EventTargets with `readyState` / `state`, and every listener is
 * counted so a leak is a number rather than an opinion.
 */

const live = { listeners: 0 };

class Counted extends EventTarget {
  #seen = new Set();
  addEventListener(type, fn) {
    const key = `${type}:${this.#id(fn)}`;
    if (!this.#seen.has(key)) { this.#seen.add(key); live.listeners += 1; }
    super.addEventListener(type, fn);
  }
  removeEventListener(type, fn) {
    // A host that fails to unbind: the listener survives its owner.
    if (this.leaky) return;
    const key = `${type}:${this.#id(fn)}`;
    if (this.#seen.delete(key)) live.listeners -= 1;
    super.removeEventListener(type, fn);
  }
  #ids = new Map();
  #id(fn) {
    if (!this.#ids.has(fn)) this.#ids.set(fn, this.#ids.size);
    return this.#ids.get(fn);
  }
}

class FakeTrack extends Counted {
  readyState = 'live';
  muted = false;
  stopped = 0;
  stop() { this.stopped += 1; this.readyState = 'ended'; }
  /** What the user agent does when the device behind the track goes away. */
  endedByPlatform() { this.readyState = 'ended'; this.dispatchEvent(new Event('ended')); }
}

const tracks = [];
const contexts = [];
let failNextGetUserMedia = false;

class FakeContext extends Counted {
  state = 'running';
  sampleRate = 16_000;
  destination = {};
  resumes = 0;
  processors = [];
  audioWorklet = { addModule: async () => { throw new Error('no worklet in test'); } };
  constructor() { super(); contexts.push(this); }
  async resume() { this.resumes += 1; this.state = 'running'; this.dispatchEvent(new Event('statechange')); }
  async close() { this.state = 'closed'; this.dispatchEvent(new Event('statechange')); }
  suspendedByPlatform(state = 'suspended') { this.state = state; this.dispatchEvent(new Event('statechange')); }
  createMediaStreamSource() { return { connect() {} }; }
  createScriptProcessor() {
    const node = { onaudioprocess: null, connect() {}, disconnect() {} };
    this.processors.push(node);
    return node;
  }
}

const mediaDevices = new (class extends Counted {
  calls = 0;
  async getUserMedia() {
    this.calls += 1;
    if (failNextGetUserMedia) {
      failNextGetUserMedia = false;
      throw Object.assign(new Error('device busy'), { name: 'NotReadableError' });
    }
    const track = new FakeTrack();
    tracks.push(track);
    return { getTracks: () => [track] };
  }
})();

Object.assign(globalThis, {
  window: { AudioContext: FakeContext },
  AudioWorkletNode: class { constructor() { throw new Error('no worklet in test'); } },
  fetch: async () => ({ ok: true, json: async () => ({ capture: {} }) }),
});
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { mediaDevices } });
const quiet = () => {};
console.info = quiet;
console.warn = quiet;

// The shipped microphone, not this package's own copy: Fire's page builds lift/src/shared/voice-web.
const bus = await import('../../src/shared/voice-web/mic-bus.ts');

const settle = async () => { for (let i = 0; i < 20; i += 1) await Promise.resolve(); };
const currentTrack = () => tracks[tracks.length - 1];
const currentContext = () => contexts[contexts.length - 1];
/** Push one frame through the newest graph, as the audio thread would. */
function driveFrame(value = 0.5) {
  const node = currentContext().processors.findLast((p) => p.onaudioprocess);
  node?.onaudioprocess({ inputBuffer: { getChannelData: () => Float32Array.of(value, value) } });
}
function assertNothingLeaked() {
  assert.equal(bus.isMicRunning(), false, 'no graph after the last release');
  assert.equal(live.listeners, 0, 'every platform listener was removed');
  assert.ok(tracks.every((t) => t.readyState === 'ended'), 'every track ever opened was stopped');
  assert.ok(contexts.every((c) => c.state === 'closed'), 'every context ever opened was closed');
}

test('a track the platform ended is replaced, and the SAME target lease keeps hearing', async () => {
  const heard = [];
  await bus.acquireMic({ speechPipeline: 'box' });
  const lease = bus.claimMicTarget('conversation-a', (f) => heard.push(f[0]));
  driveFrame(0.25);
  assert.deepEqual(heard, [0.25]);
  const before = mediaDevices.calls;

  currentTrack().endedByPlatform();
  await settle();

  assert.equal(mediaDevices.calls, before + 1, 'exactly one fresh getUserMedia — no Voice Box switch needed');
  assert.equal(currentTrack().readyState, 'live');
  driveFrame(0.75);
  assert.deepEqual(heard, [0.25, 0.75], 'the selected conversation still holds the route');
  assert.equal(bus.releaseMicTarget(lease), true, 'recovery neither replaced nor released the lease');
  bus.releaseMic();
  assertNothingLeaked();
});

test('a session that joins does not inherit a dead graph', async () => {
  await bus.acquireMic({ speechPipeline: 'box' });
  // Dead with NO event delivered — the join itself must notice.
  currentTrack().readyState = 'ended';
  const before = mediaDevices.calls;
  await bus.acquireMic({ speechPipeline: 'box' });
  assert.equal(mediaDevices.calls, before + 1);
  assert.equal(currentTrack().readyState, 'live');
  // …and a healthy graph is still shared, not reopened per session.
  await bus.acquireMic({ speechPipeline: 'box' });
  assert.equal(mediaDevices.calls, before + 1, 'one microphone for every session');
  bus.releaseMic(); bus.releaseMic(); bus.releaseMic();
  assertNothingLeaked();
});

test('a context the platform suspended is resumed, under either name', async () => {
  await bus.acquireMic({ speechPipeline: 'box' });
  for (const state of ['suspended', 'interrupted']) {
    const ctx = currentContext();
    const before = ctx.resumes;
    ctx.suspendedByPlatform(state);
    await settle();
    assert.equal(ctx.resumes, before + 1, `${state} → resume`);
    assert.equal(ctx.state, 'running');
  }
  assert.equal(contexts.filter((c) => c.state !== 'closed').length, 1, 'resumed in place — never rebuilt');
  bus.releaseMic();
  assertNothingLeaked();
});

test('a device change leaves healthy capture alone and repairs dead capture', async () => {
  await bus.acquireMic({ speechPipeline: 'box' });
  const before = mediaDevices.calls;
  mediaDevices.dispatchEvent(new Event('devicechange'));
  await settle();
  assert.equal(mediaDevices.calls, before, 'an unrelated device change costs nothing');

  // The source went away and the platform only MUTED the track.
  currentTrack().muted = true;
  mediaDevices.dispatchEvent(new Event('devicechange'));
  await settle();
  assert.equal(mediaDevices.calls, before + 1);
  assert.equal(currentTrack().muted, false);
  bus.releaseMic();
  assertNothingLeaked();
});

test('INVARIANT 1 — recovery never reopens a microphone nobody holds, and never un-mutes', async () => {
  const heard = [];
  await bus.acquireMic({ speechPipeline: 'box' });
  bus.claimMicTarget('conversation-a', (f) => heard.push(f[0]));
  bus.setMicMuted(true);
  currentTrack().endedByPlatform();
  await settle();
  driveFrame(0.9);
  assert.equal(bus.isMicMuted(), true, 'a rebuild is not an un-mute');
  assert.deepEqual(heard, [], 'a muted operator stays unheard across recovery');

  const track = currentTrack();
  const ctx = currentContext();
  bus.releaseMic(); // Stop: the last claim is gone.
  const before = mediaDevices.calls;
  // Late signals from the graph Stop tore down. (A closed context cannot be
  // re-suspended, so its late signal is the bare event.)
  track.dispatchEvent(new Event('ended'));
  ctx.dispatchEvent(new Event('statechange'));
  mediaDevices.dispatchEvent(new Event('devicechange'));
  await settle();
  assert.equal(mediaDevices.calls, before, 'no signal reopens the microphone after Stop');
  assertNothingLeaked();
});

test('INVARIANT 4 — a retired graph cannot call back into its successor', async () => {
  await bus.acquireMic({ speechPipeline: 'box' });
  const oldTrack = currentTrack();
  const oldContext = currentContext();
  oldTrack.endedByPlatform();
  await settle();
  const before = mediaDevices.calls;
  const successor = currentContext();

  oldTrack.dispatchEvent(new Event('ended'));
  oldContext.dispatchEvent(new Event('statechange'));
  await settle();
  assert.equal(mediaDevices.calls, before, 'the old track is inert');
  assert.equal(successor.state, 'running');
  assert.equal(currentContext(), successor);
  bus.releaseMic();
  assertNothingLeaked();
});

test('INVARIANT 5 — simultaneous signals are ONE rebuild, and a failed rebuild leaks nothing and retries', async () => {
  await bus.acquireMic({ speechPipeline: 'box' });
  const before = mediaDevices.calls;
  const track = currentTrack();
  track.endedByPlatform();
  track.dispatchEvent(new Event('ended'));
  mediaDevices.dispatchEvent(new Event('devicechange'));
  await settle();
  assert.equal(mediaDevices.calls, before + 1, 'single-flight');

  failNextGetUserMedia = true;
  currentTrack().endedByPlatform();
  await settle();
  assert.equal(bus.isMicRunning(), false, 'a failed rebuild leaves no half-open graph');
  mediaDevices.dispatchEvent(new Event('devicechange'));
  await settle();
  assert.equal(bus.isMicRunning(), true, 'the next device change retried — nothing was scheduled');
  bus.releaseMic();
  assertNothingLeaked();
});

test('INVARIANT 5 — the last release during a rebuild does not strand an open microphone', async () => {
  await bus.acquireMic({ speechPipeline: 'box' });
  currentTrack().endedByPlatform(); // rebuild is now mid-flight
  bus.releaseMic();                 // …and the operator pressed Stop
  await settle();
  assertNothingLeaked();
});

// LAST in the file on purpose: it leaves a listener behind, which is the point.
test('INVARIANT 1 — even on a host that FAILS to unbind a listener, a late device change cannot reopen a microphone nobody holds', async () => {
  await bus.acquireMic({ speechPipeline: 'box' });
  mediaDevices.leaky = true;
  bus.releaseMic(); // Stop — but this host keeps the devicechange listener alive
  const before = mediaDevices.calls;
  mediaDevices.dispatchEvent(new Event('devicechange'));
  await settle();
  assert.equal(mediaDevices.calls, before, 'no getUserMedia — not even one that is stopped again a moment later');
  assert.equal(bus.isMicRunning(), false);
  assert.ok(tracks.every((t) => t.readyState === 'ended'));
});
