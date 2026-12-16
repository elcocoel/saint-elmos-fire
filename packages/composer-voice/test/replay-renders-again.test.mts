// Replay renders again: "we don't have to keep copies of waveform audio lingering around",
// "when you click again, things get done better, maybe the machine was busy". A phrase's audio is dropped once heard;
// every Replay asks the engine for a fresh render, one or two phrases ahead of what is playing, never all at once.
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  __resetPlaybackAuthorityForTests,
  __setAudioContextForTests,
  admitSpeech,
  itemsForConversation,
  replayMessage,
  setFocusResolver,
  setSpeechFetcher,
} from '../lift/src/shared/voice-web/playback-authority.ts';

class FakeSource {
  buffer: unknown = null;
  onended: (() => void) | null = null;
  connect() {}
  start() { started.push(this); }
  stop() { this.onended?.(); }
}
let started: FakeSource[] = [];
const context = {
  state: 'running',
  currentTime: 0,
  createBufferSource: () => new FakeSource(),
  createGain: () => ({ gain: { value: 1, cancelScheduledValues() {}, setTargetAtTime() {} }, connect() {}, disconnect() {} }),
  decodeAudioData: async (bytes: ArrayBuffer) => ({ byteLength: bytes.byteLength, duration: 1 }),
  destination: {},
  resume: async () => {},
} as unknown as AudioContext;
const settle = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));
const KEY = 'door::chat';

async function heard(count: number): Promise<void> {
  __resetPlaybackAuthorityForTests();
  started = [];
  __setAudioContextForTests(context);
  setFocusResolver((key) => key === KEY);
  for (let n = 0; n < count; n += 1) {
    await admitSpeech({
      conversationKey: KEY,
      identity: { sequence: 100 + n, speechId: `t#${n}`, turnId: 't', messageId: 'm' },
      audio: 'AAAA',
      source: 'live',
      terminal: true,
    });
    await settle();
    started.at(-1)?.onended?.();
    await settle();
  }
}

test('a phrase heard live keeps no audio; Replay asks the engine for a fresh render of every press', async () => {
  await heard(3);
  assert.ok(itemsForConversation(KEY).every((item) => item.buffer === null), 'a waveform copy lingers after the phrase was heard');
  const asked: string[] = [];
  setSpeechFetcher(async (item) => {
    asked.push(String(item.identity.speechId));
    return new ArrayBuffer(8);
  });
  for (const press of [1, 2]) {
    started = [];
    asked.length = 0;
    assert.equal(replayMessage(KEY, 'm'), true);
    for (let n = 0; n < 3; n += 1) {
      await settle();
      started.at(-1)?.onended?.();
    }
    await settle();
    assert.deepEqual(asked, ['t#0', 't#1', 't#2'], `press ${press} did not render each phrase again`);
    assert.equal(started.length, 3);
    assert.ok(itemsForConversation(KEY).every((item) => item.buffer === null), 'a copy was kept after Replay');
  }
});

test('a long reply on a slow engine replays to its end, asking one or two phrases ahead, never all at once', async () => {
  const phrases = 24;
  await heard(phrases);
  // One render at a time, each slower than the clip; the page's own request deadline is 12 s, so what matters is how
  // many requests wait on the engine at once.
  let inFlight = 0;
  let mostAtOnce = 0;
  let engineFree: Promise<unknown> = Promise.resolve();
  const asked: string[] = [];
  setSpeechFetcher(async (item) => {
    asked.push(String(item.identity.speechId));
    inFlight += 1;
    mostAtOnce = Math.max(mostAtOnce, inFlight);
    const turn = engineFree.then(() => settle(3));
    engineFree = turn;
    await turn;
    inFlight -= 1;
    return new ArrayBuffer(8);
  });
  started = [];
  assert.equal(replayMessage(KEY, 'm'), true);
  assert.ok(inFlight <= 2, `Replay asked for ${inFlight} phrases at once`);
  for (let n = 0; n < phrases; n += 1) {
    for (let wait = 0; wait < 200 && started.length <= n; wait += 1) await settle(1);
    assert.equal(started.length, n + 1, `phrase ${n + 1} never played`);
    started.at(-1)?.onended?.();
  }
  await settle();
  assert.ok(mostAtOnce <= 2, `at most two phrases ahead; saw ${mostAtOnce} at once`);
  assert.equal(asked.length, phrases);
  assert.ok(itemsForConversation(KEY).every((item) => item.state === 'completed'), 'a phrase did not complete');
});

test('a phrase that cannot be had ends its message\'s Replay: it never starts in the middle', async () => {
  await heard(3);
  setSpeechFetcher(async (item) => (item.identity.speechId === 't#0' ? null : new ArrayBuffer(8)));
  started = [];
  assert.equal(replayMessage(KEY, 'm'), true);
  for (let n = 0; n < 4; n += 1) await settle(5);
  assert.equal(started.length, 0, 'Replay stepped past the phrase it could not have and started mid-message');
  assert.deepEqual(itemsForConversation(KEY).map((item) => item.state), ['failed', 'skipped', 'skipped']);
});
