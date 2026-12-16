// Replay stays responsive when the user jumps around (moving wildly along the line broke
// it, and it came back after about 3 s). A slow engine renders one phrase at a time (RENDER_MS). A jump must not leave
// renders nobody wants queued ahead of the phrase jumped to, and what a replay has rendered stays for that replay.
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  __resetPlaybackAuthorityForTests,
  __setAudioContextForTests,
  admitSpeech,
  itemsForConversation,
  replayMessage,
  seekMessage,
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
  decodeAudioData: async (bytes: ArrayBuffer) => ({ byteLength: bytes.byteLength, duration: 1, n: new Uint8Array(bytes)[0] }),
  destination: {},
  resume: async () => {},
} as unknown as AudioContext;
const settle = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));
const KEY = 'door::chat';
const PHRASES = 20;
const RENDER_MS = 60; // stands for 3 s a phrase

async function heard(): Promise<void> {
  __resetPlaybackAuthorityForTests();
  started = [];
  __setAudioContextForTests(context);
  setFocusResolver((key) => key === KEY);
  for (let n = 0; n < PHRASES; n += 1) {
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
  started = [];
}

/**
 * The engine: one render at a time. Like the real route, a request the page stopped waiting for is dropped only if the
 * page says so (signal); otherwise it still takes its turn on the lock.
 */
function slowEngine() {
  const log = { rendered: [] as number[], asked: [] as number[] };
  let lock: Promise<unknown> = Promise.resolve();
  setSpeechFetcher(async (item, signal) => {
    const n = Number(String(item.identity.speechId).split('#')[1]);
    log.asked.push(n);
    const mine = lock.then(async () => {
      if (signal?.aborted) return null;
      await settle(RENDER_MS);
      log.rendered.push(n);
      return Uint8Array.of(n).buffer;
    });
    lock = mine.catch(() => null);
    return mine;
  });
  return log;
}

const playingNow = () => {
  const item = itemsForConversation(KEY).find((entry) => entry.state === 'playing');
  return item ? Number(String(item.identity.speechId).split('#')[1]) : null;
};

async function until(check: () => boolean, limitMs: number): Promise<number> {
  const begun = Date.now();
  while (!check() && Date.now() - begun < limitMs) await settle(2);
  return Date.now() - begun;
}

test('wild jumping along the line: the phrase jumped to plays after about one render, and no stale render runs', async () => {
  await heard();
  const log = slowEngine();
  replayMessage(KEY, 'm');
  await until(() => playingNow() === 0, 1000);
  // Jump around fast: far, back, far, near, back.
  for (const target of [15, 9, 18, 11, 14, 6]) {
    seekMessage(KEY, 'm', target);
    await settle(5);
  }
  const took = await until(() => playingNow() === 6, 2000);
  console.log("JUMP", took, "ms; asked", log.asked.join(","), "rendered", log.rendered.join(","));
  assert.equal(playingNow(), 6, 'the phrase jumped to last never played');
  assert.ok(took <= RENDER_MS * 2.5, `the last jump waited ${took} ms behind renders nobody wanted (one render is ${RENDER_MS} ms)`);
  const stale = log.rendered.filter((n) => ![0, 1, 2, 6, 7].includes(n)).length;
  assert.ok(stale <= 1, `${stale} renders of phrases jumped away from ran on the engine: ${log.rendered.join(',')}`);
});

test('jumping back to a phrase this replay already rendered plays it at once; a new press renders everything again', async () => {
  await heard();
  const log = slowEngine();
  replayMessage(KEY, 'm');
  for (let n = 0; n < 4; n += 1) {
    await until(() => playingNow() === n, 1000);
    started.at(-1)?.onended?.();
  }
  await until(() => playingNow() === 4, 1000);
  const before = log.rendered.length;
  seekMessage(KEY, 'm', 1);
  await settle(5);
  assert.equal(playingNow(), 1, 'jumping back to a rendered phrase waited for the engine');
  assert.equal(log.rendered.filter((n) => n === 1).length, 1, 'phrase 1 was rendered a second time inside one replay');
  assert.ok(log.rendered.length >= before);
  // A new press: everything renders anew.
  log.rendered.length = 0;
  replayMessage(KEY, 'm');
  await until(() => log.rendered.includes(0), 1000);
  await until(() => playingNow() === 0, 1000);
  assert.ok(log.rendered.includes(0), 'the new press played a kept copy');
});

test('no copy outlives the replay: when the last phrase ends every audio is dropped', async () => {
  await heard();
  slowEngine();
  replayMessage(KEY, 'm');
  for (let n = 0; n < PHRASES; n += 1) {
    await until(() => playingNow() === n, 1500);
    started.at(-1)?.onended?.();
  }
  await settle(10);
  assert.ok(itemsForConversation(KEY).every((item) => item.buffer === null), 'a waveform copy outlived the replay');
});
