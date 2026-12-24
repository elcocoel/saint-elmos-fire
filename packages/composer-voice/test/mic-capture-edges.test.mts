// The ways the shared microphone went deaf without recovering until a reload (mic-bus.ts). Each test
// is one of them, in a fake microphone graph and a fake device list: no device, no sound. Timers are mocked, so a
// backoff or a grace period is a tick, not a wait.
import assert from 'node:assert/strict';
import { afterEach, mock, test } from 'node:test';

class Track extends EventTarget {
  readyState = 'live';
  muted = false;
  constructor(public group: string) { super(); }
  getSettings() { return { groupId: this.group }; }
  stop() { this.readyState = 'ended'; }
  /** What the user agent does when the device behind the track goes away. */
  endedByPlatform() { this.readyState = 'ended'; this.dispatchEvent(new Event('ended')); }
  /** What the user agent does when the system stops giving the track any sound (another app, a route change). */
  mutedByPlatform() { this.muted = true; this.dispatchEvent(new Event('mute')); }
  unmutedByPlatform() { this.muted = false; this.dispatchEvent(new Event('unmute')); }
}

type Frame = { onaudioprocess: ((event: unknown) => void) | null; connect(): void; disconnect(): void };
const contexts: Context[] = [];
/** The correlator worklet module: rejects at once unless a test holds it. */
let worklet: () => Promise<void> = async () => { throw new Error('no worklet here'); };
class Context extends EventTarget {
  state = 'running';
  sampleRate = 16_000;
  destination = {};
  resumes = 0;
  /** The platform refuses to resume this context (the call rejects; no statechange follows). */
  resumeFails = false;
  processors: Frame[] = [];
  audioWorklet = { addModule: () => worklet() };
  constructor() { super(); contexts.push(this); }
  async resume() {
    this.resumes += 1;
    if (this.resumeFails) throw Object.assign(new Error('cannot resume'), { name: 'InvalidStateError' });
    this.state = 'running';
    this.dispatchEvent(new Event('statechange'));
  }
  async close() { this.state = 'closed'; this.dispatchEvent(new Event('statechange')); }
  suspendedByPlatform(state = 'suspended') { this.state = state; this.dispatchEvent(new Event('statechange')); }
  createMediaStreamSource() { return { connect() {} }; }
  createScriptProcessor() {
    const node: Frame = { onaudioprocess: null, connect() {}, disconnect() {} };
    this.processors.push(node);
    return node;
  }
}

let defaultGroup = 'built-in';
const tracks: Track[] = [];
const asked: MediaStreamConstraints[] = [];
/** getUserMedia rejects this many more times (a device another app holds, a route still switching). */
let failures = 0;
/** While set, getUserMedia waits for it (a slow route switch, a permission prompt). */
let gate: Promise<void> | null = null;
/** This many getUserMedia calls report a device change before they answer (iOS: the first press after opening). */
let changesWhileOpening = 0;
const deviceWatchers = new Set<() => void>();
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: {
  mediaDevices: {
    async getUserMedia(constraints: MediaStreamConstraints) {
      asked.push(constraints);
      const audio = constraints.audio as MediaTrackConstraints;
      if ((audio?.deviceId as ConstrainDOMStringParameters | undefined)?.exact === 'unplugged') {
        throw Object.assign(new Error('no such device'), { name: 'OverconstrainedError' });
      }
      const group = defaultGroup;
      if (gate) await gate;
      if (changesWhileOpening > 0) { changesWhileOpening -= 1; for (const fn of [...deviceWatchers]) fn(); }
      if (failures > 0) {
        failures -= 1;
        throw Object.assign(new Error('device busy'), { name: 'NotReadableError' });
      }
      const track = new Track(group);
      tracks.push(track);
      return { getTracks: () => [track] };
    },
    enumerateDevices: async () => [{ kind: 'audioinput', deviceId: 'default', groupId: defaultGroup }],
    addEventListener(_: string, fn: () => void) { deviceWatchers.add(fn); },
    removeEventListener(_: string, fn: () => void) { deviceWatchers.delete(fn); },
  },
} });
Object.defineProperty(globalThis, 'window', { configurable: true, value: { AudioContext: Context } });
(globalThis as Record<string, unknown>).fetch = async () => ({ ok: false, status: 404, json: async () => ({}) });
console.info = () => {};
console.warn = () => {};

let hidden = false;
Object.defineProperty(globalThis, 'document', { configurable: true, value: {
  get visibilityState() { return hidden ? 'hidden' : 'visible'; },
} });

mock.timers.enable({ apis: ['setTimeout'] });
const bus = await import('../lift/src/shared/voice-web/mic-bus.ts');

const settle = async () => { for (let i = 0; i < 50; i += 1) await new Promise<void>((resolve) => setImmediate(resolve)); };
/** Let `ms` of mocked time pass, with the promises each timer starts run to the end. */
async function pass(ms: number) {
  for (let t = 0; t < ms; t += 100) { mock.timers.tick(100); await settle(); }
}
const currentTrack = () => tracks[tracks.length - 1];
const currentContext = () => contexts[contexts.length - 1];
const deviceChange = () => { for (const fn of [...deviceWatchers]) fn(); };
const opened = () => asked.length;

/** Back to nothing held after every test, passed or failed. */
afterEach(async () => {
  for (let i = 0; i < 10; i += 1) bus.releaseMic();
  failures = 0;
  gate = null;
  changesWhileOpening = 0;
  worklet = async () => { throw new Error('no worklet here'); };
  defaultGroup = 'built-in';
  hidden = false;
  await pass(10_000);
});

test('1. a context the platform will not resume is rebuilt once, not left suspended', async () => {
  await bus.acquireMic({ speechPipeline: 'x' });
  const before = opened();
  const ctx = currentContext();
  ctx.resumeFails = true;
  ctx.suspendedByPlatform('interrupted');
  await settle();
  assert.equal(ctx.resumes, 1, 'resume was tried first');
  assert.equal(opened(), before + 1, 'then one fresh microphone');
  assert.notEqual(currentContext(), ctx);
  assert.equal(currentContext().state, 'running');
  await pass(10_000);
  assert.equal(opened(), before + 1, 'once');
});

test('3. a rebuild that failed is tried again on its own, a few times', async () => {
  await bus.acquireMic({ speechPipeline: 'x' });
  const before = opened();
  failures = 1;                            // the device is busy for a moment
  currentTrack().endedByPlatform();
  await settle();
  assert.equal(opened(), before + 1);
  assert.equal(bus.isMicRunning(), false, 'the rebuild failed');
  await pass(2_000);                       // no device change, no new session
  assert.equal(bus.isMicRunning(), true, 'tried again without any other signal');
  assert.equal(currentTrack().readyState, 'live');
});

test('3. a failed move to the new default input is tried again', async () => {
  defaultGroup = 'headset-a';
  await bus.acquireMic({ speechPipeline: 'x' });
  defaultGroup = 'headset-b';
  currentTrack().group = 'built-in';       // the platform moved the live track
  failures = 1;
  deviceChange();
  await pass(500);                         // the change settles, the move fails
  assert.equal(bus.isMicRunning(), false);
  await pass(2_000);
  assert.equal(bus.isMicRunning(), true, 'tried again');
  assert.equal(currentTrack().group, 'headset-b', 'on the new default');
});

test('3. the retries stop: a few tries, then the next signal starts again', async () => {
  await bus.acquireMic({ speechPipeline: 'x' });
  const before = opened();
  failures = 1_000;                        // the microphone is gone for good
  currentTrack().endedByPlatform();
  await pass(60_000);
  const tried = opened() - before;
  assert.ok(tried >= 2 && tried <= 5, `a few tries, not a loop (${tried})`);
  await pass(60_000);
  assert.equal(opened() - before, tried, 'then nothing more');
  failures = 0;
  deviceChange();
  await settle();
  assert.equal(bus.isMicRunning(), true, 'a device change still brings it back');
});

test('4. a track that goes away while its own start is still setting up is rebuilt after that start', async () => {
  await bus.acquireMic({ speechPipeline: 'x' });
  const before = opened();
  let finishSetup!: () => void;
  worklet = () => new Promise<void>((_, reject) => { finishSetup = () => reject(new Error('no worklet here')); });
  currentTrack().endedByPlatform();        // a rebuild starts…
  await settle();
  const opening = currentTrack();
  assert.equal(opened(), before + 1);
  opening.endedByPlatform();               // …and the device it just opened goes away before it is set up
  deviceChange();
  await settle();
  worklet = async () => { throw new Error('no worklet here'); };   // the next start sets up at once
  finishSetup();
  await pass(500);
  assert.equal(opened(), before + 2, 'one more microphone after the start that was under way');
  assert.equal(currentTrack().readyState, 'live');
});

test('4. a default input that changes during a start is followed once the start is done', async () => {
  await bus.acquireMic({ speechPipeline: 'x' });
  let open!: () => void;
  gate = new Promise<void>((resolve) => { open = resolve; });
  currentTrack().endedByPlatform();        // a rebuild asks for the default input, built-in, and waits…
  await settle();
  defaultGroup = 'headset-b';              // …while new headphones become the default
  deviceChange();
  await pass(500);                         // the change settles while the start still runs
  gate = null;
  open();
  await pass(500);
  assert.equal(currentTrack().group, 'headset-b', 'moved to the new default after the start');
});

test('2. a track the system keeps muted is rebuilt once; a short mute is left alone', async () => {
  await bus.acquireMic({ speechPipeline: 'x' });
  const before = opened();
  currentTrack().mutedByPlatform();        // a route switch: muted for a moment
  await pass(1_000);
  currentTrack().unmutedByPlatform();
  await pass(10_000);
  assert.equal(opened(), before, 'a short mute costs nothing');

  currentTrack().mutedByPlatform();        // muted, and nothing else happens
  await pass(10_000);
  assert.equal(opened(), before + 1, 'rebuilt once');
  assert.equal(currentTrack().muted, false);
  assert.equal(currentTrack().readyState, 'live');

  currentTrack().mutedByPlatform();        // the new track is muted too, at once: no loop
  await pass(30_000);
  assert.equal(opened(), before + 1, 'once per muted spell');
  currentTrack().unmutedByPlatform();      // the spell ends; a later one is rebuilt again
  currentTrack().mutedByPlatform();
  await pass(10_000);
  assert.equal(opened(), before + 2);
});

test('2. a page the user cannot see is left muted: the system mutes a hidden page and un-mutes it on return', async () => {
  await bus.acquireMic({ speechPipeline: 'x' });
  const before = opened();
  hidden = true;
  currentTrack().mutedByPlatform();
  await pass(30_000);
  assert.equal(opened(), before);
  assert.equal(bus.isMicRunning(), true);
});

test('6. an input device asked for is the one opened; one that is gone falls back to the default', async () => {
  await bus.acquireMic({ speechPipeline: 'x', inputDeviceId: 'usb-mic' });
  assert.deepEqual((asked[asked.length - 1].audio as MediaTrackConstraints).deviceId, { exact: 'usb-mic' });
  bus.releaseMic();

  const before = opened();
  await bus.acquireMic({ speechPipeline: 'x', inputDeviceId: 'unplugged' });
  assert.equal(opened(), before + 2, 'asked for it, then for the default');
  assert.equal((asked[asked.length - 1].audio as MediaTrackConstraints).deviceId, undefined);
  assert.equal(bus.isMicRunning(), true);
  bus.releaseMic();

  await bus.acquireMic({ speechPipeline: 'x' });
  assert.equal((asked[asked.length - 1].audio as MediaTrackConstraints).deviceId, undefined, 'none asked: the default');
});

// The first press after opening Fire, on the iPhone. Opening the microphone is itself a device change
// there: the list of devices grows and the route moves, while that very start is still running. The change found no
// microphone yet and asked for a rebuild, which held the start's voice pipeline for another one and threw the healthy
// microphone away. Each reopening moved the route again, so the iPhone went round more than once, deaf meanwhile. Off
// and on again changed no device, so the second press worked.
/** The changes a device reports while getUserMedia opens the microphone: `times` openings in a row, then no more. */
function phoneRoute(times: number) { changesWhileOpening = times; }

for (const [device, changes] of [['iPad', 1], ['iPhone', 3]] as const) {
  test(`7. the first press opens the microphone once and keeps it (${device}: ${changes} device change(s) while it opens)`, async () => {
    const before = opened();
    const pipelines: (string | null)[] = [];
    const quiet = globalThis.fetch;
    globalThis.fetch = (async (url: string) => {
      pipelines.push(new URL(String(url), 'http://fire').searchParams.get('speech_pipeline'));
      return { ok: false, status: 404, json: async () => ({}) };
    }) as unknown as typeof fetch;
    try {
      phoneRoute(changes);
      await bus.acquireMic({ speechPipeline: 'x' });
      const first = currentTrack();
      const heard: number[] = [];
      const lease = bus.claimMicTarget('chat', (frame) => { heard.push(frame.length); });
      await pass(10_000);
      currentContext().processors.at(-1)!.onaudioprocess?.({ inputBuffer: { getChannelData: () => new Float32Array(512) } });
      bus.releaseMicTarget(lease);
      assert.deepEqual(pipelines, ['x'], 'one start, on the voice it was asked for');
      assert.equal(opened(), before + 1, 'one microphone');
      assert.equal(first.readyState, 'live', 'the one the press opened');
      assert.equal(heard.length, 1);

      bus.releaseMic();                     // off, and on again: as before
      await bus.acquireMic({ speechPipeline: 'x' });
      await pass(10_000);
      assert.equal(opened(), before + 2, 'the second press opens one too');
    } finally {
      globalThis.fetch = quiet;
    }
  });
}

test('7. a first press whose own microphone goes away while it opens still gets a new one, on the same voice', async () => {
  const before = opened();
  let once = true;
  phoneRoute(1);
  worklet = async () => {
    if (once) { once = false; currentTrack().endedByPlatform(); }
    throw new Error('no worklet here');
  };
  await bus.acquireMic({ speechPipeline: 'x' });
  await pass(500);
  assert.equal(opened(), before + 2);
  assert.equal(currentTrack().readyState, 'live');
  await bus.acquireMic({ speechPipeline: 'x' });
  assert.equal(opened(), before + 2, 'a session that joins on that voice finds it, and opens nothing');
});

test('7. off while the first press is still opening stays off', async () => {
  phoneRoute(3);
  const opening = bus.acquireMic({ speechPipeline: 'x' });
  await opening;
  bus.releaseMic();
  await pass(10_000);
  assert.equal(bus.isMicRunning(), false);
  assert.equal(currentTrack().readyState, 'ended');
});
