// Pause holds, and a reply steps by sentence. Pause on a reply of two phrases or more
// must not start the next phrase (the scheduler stepping over the paused one).
// While a reply sounds, its playback line plays it from any sentence (`seekMessage`) and its arrows step a sentence
// (`stepMessage`); a paused reply steps and stays paused. Each phrase is its own clip, as on the page; these fakes end a stopped buffer a moment later, as a
// browser does, never inside `stop()`.
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  __resetPlaybackAuthorityForTests,
  __setAudioContextForTests,
  admitSpeech,
  itemsForConversation,
  messagePhrases,
  pausePlayback,
  replayMessage,
  resumePlayback,
  seekMessage,
  setFocusResolver,
  setSpeechFetcher,
  soundingProgress,
  stepMessage,
} from '../lift/src/shared/voice-web/playback-authority.ts';
import { messagePlaybackState } from '../lift/src/lib/voice/message-playback.ts';

class FakeSource {
  buffer: { name: number; duration: number } | null = null;
  onended: (() => void) | null = null;
  offset = 0;
  stopped = false;
  connect() {}
  start(_when = 0, offset = 0) { this.offset = offset; started.push(this); }
  stop() {
    if (this.stopped) return;
    this.stopped = true;
    setTimeout(() => this.onended?.(), 0);
  }
  /** The buffer plays to its end. */
  end() { this.stopped = true; this.onended?.(); }
}
let started: FakeSource[] = [];
const context = {
  state: 'running',
  currentTime: 10,
  createBufferSource: () => new FakeSource(),
  createGain: () => ({ gain: { value: 1, cancelScheduledValues() {}, setTargetAtTime() {} }, connect() {}, disconnect() {} }),
  decodeAudioData: async (bytes: ArrayBuffer) => ({ name: new Uint8Array(bytes)[0], duration: 4 }),
  destination: {},
  resume: async () => {},
} as unknown as AudioContext & { currentTime: number };
const settle = () => new Promise((resolve) => setTimeout(resolve, 5));
const KEY = 'door::chat';
const audio = (n: number) => Buffer.from([n]).toString('base64');

/** Phrase n of a reply: its sequence is n, its clip says n. */
async function phrase(n: number, messageId: string, turnId = 't1') {
  await admitSpeech({
    conversationKey: KEY,
    identity: { sequence: n, speechId: `${turnId}#${n}`, turnId, messageId },
    audio: audio(n),
    source: 'live',
    terminal: true,
  });
}

/** A live reply of three phrases (1, 2, 3), sounding its first. */
async function sounding(): Promise<FakeSource> {
  __resetPlaybackAuthorityForTests();
  started = [];
  context.currentTime = 10;
  __setAudioContextForTests(context);
  setFocusResolver((key) => key === KEY);
  // A heard phrase's audio is gone; going back to it renders it again (the engine's fresh render says its number).
  setSpeechFetcher(async (item) => Uint8Array.of(Number(String(item.identity.speechId).split('#')[1])).buffer);
  for (const n of [1, 2, 3]) await phrase(n, 'm1');
  await settle();
  assert.deepEqual(names(), [1], 'the reply did not start on its first phrase');
  return started[0]!;
}

const names = () => started.map((source) => source.buffer?.name);
const stateOf = (messageId: string) =>
  messagePlaybackState(itemsForConversation(KEY).filter((item) => item.identity.messageId === messageId))?.state;

test('Pause holds: the next sentence of the reply does not start', async () => {
  await sounding();
  context.currentTime = 11.5;
  pausePlayback(KEY);
  await settle();
  assert.deepEqual(names(), [1], 'Pause started the next sentence');
  assert.equal(stateOf('m1'), 'paused');
  resumePlayback(KEY);
  await settle();
  assert.deepEqual(names(), [1, 1], 'Resume did not go on with the paused sentence');
  assert.equal(started.at(-1)!.offset, 1.5, 'Resume did not start where it paused');
  started.at(-1)!.end();
  await settle();
  assert.deepEqual(names(), [1, 1, 2], 'the reply did not go on after the resumed sentence');
});

test("Pause holds the turn's later replies too; a later turn still speaks", async () => {
  await sounding();
  await phrase(4, 'm2'); // the same turn's next reply, waiting
  pausePlayback(KEY);
  await settle();
  assert.deepEqual(names(), [1], "the turn's next reply started under the pause");
  await phrase(10, 'm3', 't2'); // a new turn's reply
  await settle();
  assert.deepEqual(names(), [1, 10], 'a later turn stayed silent behind the pause');
  assert.equal(stateOf('m1'), 'paused');
});

test('Play on another reply ends the paused one, and plays', async () => {
  await sounding();
  await phrase(4, 'm2');
  pausePlayback(KEY);
  await settle();
  assert.equal(replayMessage(KEY, 'm2'), true);
  await settle();
  assert.deepEqual(names(), [1, 4], 'Play on another reply was held back by the pause');
  assert.notEqual(stateOf('m1'), 'paused', 'the paused reply stayed paused');
});

test('next sentence: the reply goes on from the next phrase', async () => {
  await sounding();
  assert.equal(stepMessage(KEY, 'm1', 1), true);
  await settle();
  assert.deepEqual(names(), [1, 2]);
  assert.equal(started.at(-1)!.offset, 0);
  started.at(-1)!.end();
  await settle();
  assert.deepEqual(names(), [1, 2, 3], 'the reply did not go on after the step');
  started.at(-1)!.end();
  await settle();
  assert.deepEqual(names(), [1, 2, 3], 'a skipped sentence came back');
  assert.equal(stateOf('m1'), 'played');
});

test('previous sentence: the phrase before, then on from there', async () => {
  const first = await sounding();
  first.end();
  await settle();
  assert.deepEqual(names(), [1, 2]);
  assert.equal(stepMessage(KEY, 'm1', -1), true);
  await settle();
  assert.deepEqual(names(), [1, 2, 1], 'previous sentence did not play the phrase before');
  started.at(-1)!.end();
  await settle();
  assert.deepEqual(names(), [1, 2, 1, 2], 'the reply did not go on from the previous sentence');
});

test('previous on the first sentence starts it again', async () => {
  await sounding();
  context.currentTime = 12;
  stepMessage(KEY, 'm1', -1);
  await settle();
  assert.deepEqual(names(), [1, 1]);
  assert.equal(started.at(-1)!.offset, 0, 'the first sentence did not start from its beginning');
});

test('next on the last sentence ends the reply', async () => {
  const first = await sounding();
  first.end();
  await settle();
  started.at(-1)!.end();
  await settle();
  assert.deepEqual(names(), [1, 2, 3]);
  stepMessage(KEY, 'm1', 1);
  await settle();
  assert.deepEqual(names(), [1, 2, 3], 'something played after the last sentence');
  assert.ok(stateOf('m1') === 'played' || stateOf('m1') === 'skipped', `the reply is ${stateOf('m1')}`);
});

test('a paused reply steps and stays paused; Resume plays from the new sentence', async () => {
  await sounding();
  context.currentTime = 11;
  pausePlayback(KEY);
  await settle();
  assert.equal(stepMessage(KEY, 'm1', 1), true);
  await settle();
  assert.deepEqual(names(), [1], 'stepping a paused reply started it');
  assert.equal(stateOf('m1'), 'paused');
  resumePlayback(KEY);
  await settle();
  assert.deepEqual(names(), [1, 2], 'Resume did not play the sentence it stepped to');
  assert.equal(started.at(-1)!.offset, 0);
  context.currentTime = 12;
  pausePlayback(KEY);
  await settle();
  stepMessage(KEY, 'm1', -1);
  await settle();
  assert.deepEqual(names(), [1, 2], 'stepping back on a paused reply started it');
  resumePlayback(KEY);
  await settle();
  assert.deepEqual(names(), [1, 2, 1], 'Resume did not play the sentence it stepped back to');
});

test('nothing steps when the reply is not sounding', async () => {
  const first = await sounding();
  first.end();
  await settle();
  assert.equal(stepMessage(KEY, 'nobody', 1), false);
});

test('the line: playing from a later sentence passes over the ones between', async () => {
  await sounding();
  assert.equal(seekMessage(KEY, 'm1', 2), true);
  await settle();
  assert.deepEqual(names(), [1, 3]);
  started.at(-1)!.end();
  await settle();
  assert.deepEqual(names(), [1, 3], 'a passed-over sentence played');
  assert.equal(stateOf('m1'), 'played');
});

test('the line: playing from an earlier sentence goes on from there', async () => {
  await sounding();
  seekMessage(KEY, 'm1', 2);
  await settle();
  seekMessage(KEY, 'm1', 0);
  await settle();
  assert.deepEqual(names(), [1, 3, 1]);
  started.at(-1)!.end();
  await settle();
  started.at(-1)!.end();
  await settle();
  assert.deepEqual(names(), [1, 3, 1, 2, 3]);
});

test('the line plays a paused reply from the sentence chosen', async () => {
  await sounding();
  pausePlayback(KEY);
  await settle();
  seekMessage(KEY, 'm1', 1, true);
  await settle();
  assert.deepEqual(names(), [1, 2]);
  assert.equal(stateOf('m1'), 'playing');
});

test("the line reads the reply's phrases and how far the sounding one is", async () => {
  await sounding();
  assert.deepEqual(messagePhrases(KEY, 'm1').map((phrase) => phrase.identity.sequence), [1, 2, 3]);
  context.currentTime = 11; // a second into a 4 s clip
  assert.deepEqual(soundingProgress(KEY), { key: messagePhrases(KEY, 'm1')[0]!.key, fraction: 0.25 });
  pausePlayback(KEY);
  context.currentTime = 30;
  assert.equal(soundingProgress(KEY)?.fraction, 0.25, 'a paused phrase moved on');
});
