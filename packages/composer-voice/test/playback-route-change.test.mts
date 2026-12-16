import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import {
  __resetPlaybackAuthorityForTests, admitSpeech, ensureAudioContext, itemsForConversation,
  renewAudioContext, setEndpointOutputMuted, setFocusResolver,
} from '../lift/src/shared/voice-web/playback-authority.ts';
import { acquireMic, releaseMic } from '../lift/src/shared/voice-web/mic-bus.ts';

class Gain {
  gain = { value: 1, setTargetAtTime() {}, cancelScheduledValues() {} };
  connect() { return this; }
  disconnect() {}
}
class Source {
  buffer: unknown;
  onended: (() => void) | null = null;
  stops = 0;
  connect() {}
  start() { starts.push(this); }
  stop() { this.stops++; this.onended?.(); }
  end() { this.onended?.(); }
}
class Context extends EventTarget {
  state = 'running';
  currentTime = 0;
  destination = {};
  resumes = 0;
  gains: Gain[] = [];
  constructor() { super(); contexts.push(this); }
  createGain() { const gain = new Gain(); this.gains.push(gain); return gain; }
  createBufferSource() { return new Source(); }
  createMediaStreamSource() { return { connect() {} }; }
  createScriptProcessor() { return { connect() {}, disconnect() {}, onaudioprocess: null }; }
  async decodeAudioData() { return { duration: 1 }; }
  async resume() { this.resumes++; this.change('running'); }
  async close() { this.change('closed'); }
  change(state: string) { this.state = state; this.dispatchEvent(new Event('statechange')); }
}
let contexts: Context[] = [];
let starts: Source[] = [];
let devices: EventTarget;
const key = 'home::chat';
const settle = () => new Promise(resolve => setTimeout(resolve, 0));
async function phrase(sequence: number) {
  await admitSpeech({ conversationKey: key, identity: { sequence, speechId: `turn#${sequence}`, turnId: 'turn' },
    audio: 'AAAA', source: 'live', terminal: true });
  await settle();
}
beforeEach(() => {
  __resetPlaybackAuthorityForTests();
  contexts = []; starts = []; devices = new EventTarget();
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { mediaDevices: devices } });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { AudioContext: Context } });
  setFocusResolver(candidate => candidate === key);
  ensureAudioContext();
});
afterEach(() => { __resetPlaybackAuthorityForTests(); });

for (const signal of ['devicechange', 'interrupted', 'suspended']) {
  test(`${signal} renews between phrases without cutting, losing or repeating either one`, async () => {
    await phrase(1); await phrase(2);
    const old = contexts[0];
    const first = starts[0];
    if (signal === 'devicechange') devices.dispatchEvent(new Event(signal));
    else old.change(signal);
    await settle();
    assert.equal(first.stops, 0);
    assert.equal(contexts.length, 1, 'the playing phrase retains its context');
    if (signal !== 'devicechange') assert.equal(old.resumes, 1, 'resume the interrupted phrase so it can finish');
    first.end();
    await settle();
    assert.equal(contexts.length, 2, 'next phrase must use a fresh output');
    assert.equal(old.state, 'closed');
    assert.equal(starts.length, 2);
    starts[1].end();
    assert.deepEqual(itemsForConversation(key).map(item => item.state), ['completed', 'completed']);
    // Retired contexts cannot renew their successor, even if a stale event arrives.
    old.change('interrupted');
    assert.equal(contexts.length, 2);
  });
}

test('route changes while idle renew immediately, keep mute, and survive a fresh session start', async () => {
  renewAudioContext(); // initial mic acquisition after a fresh page / restart
  const initial = contexts.at(-1)!;
  setEndpointOutputMuted(key, true);
  devices.dispatchEvent(new Event('devicechange')); // AirPods connect later
  const fresh = contexts.at(-1)!;
  assert.notEqual(fresh, initial);
  assert.equal(initial.state, 'closed');
  await phrase(1);
  assert.equal(fresh.gains.at(-1)?.gain.value, 0, 'mute survives route renewal');
  assert.equal(starts.length, 1);
});

test('initial autoplay suspension is resumed without replacing contexts in a loop', async () => {
  contexts[0].state = 'suspended';
  const original = ensureAudioContext();
  await settle();
  assert.equal(ensureAudioContext(), original);
  assert.equal(contexts.length, 1);
});

test('a delayed microphone rebuild renews playback after the new input takes the route', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ capture: {} }));
  let track = { readyState: 'live', stop() { this.readyState = 'ended'; } };
  let unblock: (() => void) | undefined;
  let requests = 0;
  Object.assign(devices, { getUserMedia: async () => {
    if (requests++ > 0) await new Promise<void>(resolve => { unblock = resolve; });
    track = { readyState: 'live', stop() { this.readyState = 'ended'; } };
    const ownTrack = track;
    return { getTracks: () => [ownTrack] };
  } });
  try {
    await acquireMic();
    renewAudioContext(); // conversation-session's initial mic acquisition
    track.readyState = 'ended';
    devices.dispatchEvent(new Event('devicechange'));
    await settle();
    const beforeMicTookRoute = ensureAudioContext();
    assert.ok(unblock);
    unblock();
    await settle(); await settle();
    assert.notEqual(ensureAudioContext(), beforeMicTookRoute, 'playback must postdate the recovered input');
  } finally { releaseMic(); globalThis.fetch = originalFetch; }
});
