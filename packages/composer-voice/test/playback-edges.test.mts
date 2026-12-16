// Smooth edges on the page: no clicks at the start and end of phrases. The
// engine fades each Chatterbox phrase's last 10 ms out; on the page, the playback authority started
// and stopped every buffer in one step: Stop, pause, a chat switch or mute cut a word mid-sound, and a resume
// started mid-word at full level. Each buffer now goes in and out through its own gain over about 5 ms, and mute
// ramps down the same way.
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  __resetPlaybackAuthorityForTests,
  __setAudioContextForTests,
  admitSpeech,
  pausePlayback,
  resumePlayback,
  setEndpointOutputMuted,
  setFocusResolver,
  stopPlayback,
} from '../lift/src/shared/voice-web/playback-authority.ts';

type Ramp = { target: number; at: number; tau: number };

class FakeGain {
  readonly ramps: Ramp[] = [];
  readonly steps: number[] = [];
  readonly to: unknown[] = [];
  private level = 1;
  readonly gain = {
    cancelScheduledValues: () => {},
    setTargetAtTime: (target: number, at: number, tau: number) => { this.ramps.push({ target, at, tau }); },
    get value() { return gainOf.get(this)?.level ?? 1; },
    set value(next: number) {
      const node = gainOf.get(this);
      if (!node) return;
      node.level = next;
      node.steps.push(next);
    },
  };
  constructor() { gainOf.set(this.gain, this); }
  connect(next: unknown) { this.to.push(next); }
  disconnect() {}
  get initial() { return this.steps[0] ?? 1; }
}
const gainOf = new WeakMap<object, FakeGain>();

class FakeSource {
  buffer: unknown = null;
  onended: (() => void) | null = null;
  to: unknown = null;
  startedAt: [number, number] | null = null;
  stoppedAt: number | undefined | null = null;
  connect(next: unknown) { this.to = next; }
  start(when = 0, offset = 0) { this.startedAt = [when, offset]; sources.push(this); }
  stop(when?: number) { this.stoppedAt = when; this.onended?.(); }
}

let sources: FakeSource[] = [];
const destination = {};
const context = {
  state: 'running',
  currentTime: 10,
  createBufferSource: () => new FakeSource(),
  createGain: () => new FakeGain(),
  decodeAudioData: async (bytes: ArrayBuffer) => ({ byteLength: bytes.byteLength, duration: 2 }),
  destination,
  resume: async () => {},
} as unknown as AudioContext & { currentTime: number };
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const KEY = 'door::chat';

async function playing(): Promise<FakeSource> {
  __resetPlaybackAuthorityForTests();
  sources = [];
  context.currentTime = 10;
  __setAudioContextForTests(context);
  setFocusResolver((key) => key === KEY);
  await admitSpeech({
    conversationKey: KEY,
    identity: { sequence: 1, speechId: 't#0', turnId: 't', messageId: 'm1' },
    audio: 'AAAA',
    source: 'live',
    terminal: true,
  });
  await settle();
  const source = sources.at(-1);
  assert.ok(source, 'the phrase started');
  return source;
}

/** The buffer's own gain: between the source and the conversation's output gain. */
function edgeOf(source: FakeSource): FakeGain {
  const edge = source.to;
  assert.ok(edge instanceof FakeGain, 'the source has no gain of its own');
  const output = edge.to[0];
  assert.ok(output instanceof FakeGain && output !== edge, 'the edge gain does not feed the output gain');
  assert.ok(output.to.includes(destination), 'the output gain does not reach the speakers');
  return edge;
}

const SHORT = 0.002; // a ramp of a few milliseconds: no audible fade, no click

test('a phrase comes in from silence over a few milliseconds', async () => {
  const edge = edgeOf(await playing());
  assert.equal(edge.initial, 0, 'the buffer starts at full level');
  assert.deepEqual(edge.ramps.map(({ target }) => target), [1]);
  assert.ok(edge.ramps[0].tau > 0 && edge.ramps[0].tau <= SHORT, `the ramp in is ${edge.ramps[0].tau}s`);
});

test('Stop ramps the sound down before the buffer stops', async () => {
  const source = await playing();
  const edge = edgeOf(source);
  context.currentTime = 10.5;
  stopPlayback(KEY);
  const down = edge.ramps.at(-1);
  assert.equal(down?.target, 0, 'Stop cut the sound in one step');
  assert.ok(down && down.at === 10.5 && down.tau <= SHORT);
  assert.ok(typeof source.stoppedAt === 'number' && source.stoppedAt > 10.5, 'the buffer stopped before the ramp ended');
  assert.ok((source.stoppedAt as number) - 10.5 <= 0.02, 'the buffer kept sounding long after Stop');
});

test('pause ramps down, and resume comes back in from silence where it paused', async () => {
  const first = await playing();
  context.currentTime = 10.75;
  pausePlayback(KEY);
  assert.equal(edgeOf(first).ramps.at(-1)?.target, 0, 'pause cut the sound in one step');
  assert.ok(typeof first.stoppedAt === 'number' && first.stoppedAt > 10.75);
  context.currentTime = 12;
  resumePlayback(KEY);
  const resumed = sources.at(-1);
  assert.ok(resumed && resumed !== first, 'resume started no new buffer');
  assert.equal(resumed.startedAt?.[1], 0.75, 'resume did not start where it paused');
  const edge = edgeOf(resumed);
  assert.equal(edge.initial, 0, 'resume started mid-word at full level');
  assert.deepEqual(edge.ramps.map(({ target }) => target), [1]);
});

test('mute ramps the output down instead of stepping it', async () => {
  const source = await playing();
  const output = edgeOf(source).to[0] as FakeGain;
  const stepsBefore = output.steps.length;
  context.currentTime = 11;
  setEndpointOutputMuted(KEY, true);
  assert.equal(output.steps.length, stepsBefore, 'mute stepped the level to 0');
  const down = output.ramps.at(-1);
  assert.ok(down && down.target === 0 && down.at === 11 && down.tau <= SHORT);
});
