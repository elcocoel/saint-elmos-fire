// Play and Resume wait for the user to finish. A replayed or resumed phrase took the floor whatever the user was doing:
// the mic stopped streaming with their utterance still open, so it never ended, and talking over the reply was never
// heard. The page now asks the engine (`speech-floor`, the rule live phrases have) before such a phrase takes the floor.
// Fire's real transport against a stubbed `fetch`: no engine, no sound.
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  __resetPlaybackAuthorityForTests,
  __setAudioContextForTests,
  admitSpeech,
  isFloorHolder,
  itemsForConversation,
  pausePlayback,
  replayMessage,
  resumePlayback,
  seekMessage,
  setFocusedConversation,
  skipMessage,
  stopPlayback,
  waitingMessage,
} from '../lift/src/shared/voice-web/playback-authority.ts';
import { bindSpeechTransport, recoverConversationSpeech, resetSpeechRecovery } from '../lift/src/shared/voice-web/speech-recovery.ts';
import { createSpeechTransport } from '../lift/src/lib/voice/speech-transport.ts';

class FakeSource {
  buffer: unknown = null;
  onended: (() => void) | null = null;
  connect() {}
  start() { started += 1; latest = this; }
  stop() { setTimeout(() => this.onended?.(), 0); }
}
let started = 0;
let latest: FakeSource | null = null;
const context = {
  state: 'running',
  currentTime: 0,
  createBufferSource: () => new FakeSource(),
  createGain: () => ({ gain: { value: 1, cancelScheduledValues() {}, setTargetAtTime() {} }, connect() {}, disconnect() {} }),
  decodeAudioData: async () => ({ duration: 4 }),
  destination: {},
  resume: async () => {},
} as unknown as AudioContext;
const settle = (ms = 8) => new Promise((resolve) => setTimeout(resolve, ms));

const KEY = 'door::chat';
const OTHER = 'door::other';
const listed = [0, 1, 2].map((i) => ({
  speechId: `t1#${i}`, turnId: 't1', sequence: 100_000 + i, mime: 'audio/ogg', bytes: 0, messageId: 'm1',
}));

type Ask = { chat: string; aborted: boolean; answer: (status?: number) => void; fail: () => void };

/** The engine: lists, renders, and holds each `speech-floor` question until the test answers it. */
async function page({ hold = true } = {}): Promise<Ask[]> {
  __resetPlaybackAuthorityForTests();
  resetSpeechRecovery();
  started = 0;
  __setAudioContextForTests(context);
  setFocusedConversation(KEY);
  const asks: Ask[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://door');
    const floor = /\/sessions\/([^/]+)\/speech-floor$/.exec(url.pathname);
    if (floor) {
      return new Promise<Response>((resolve, reject) => {
        const ask: Ask = {
          chat: floor[1]!, aborted: false,
          answer: (status = 200) => resolve(Response.json({}, { status })),
          fail: () => reject(new TypeError('network')),
        };
        init?.signal?.addEventListener('abort', () => { ask.aborted = true; reject(new DOMException('', 'AbortError')); });
        asks.push(ask);
        if (!hold) ask.answer();
      });
    }
    if (/\/speech\/.+$/.test(url.pathname)) return new Response(new Uint8Array([1]), { status: 200 });
    const after = Number(url.searchParams.get('after_sequence'));
    return Response.json({ speech: listed.filter((e) => e.sequence > after) });
  }) as typeof fetch;
  const transport = createSpeechTransport('http://door/runtime-doors/chat');
  bindSpeechTransport(transport);
  await recoverConversationSpeech(transport, KEY, 'chat');
  return asks;
}
const states = () => itemsForConversation(KEY).map((item) => item.state);

test('Play on a message waits for the user, then plays it whole', async () => {
  const asks = await page();
  replayMessage(KEY, 'm1');
  await settle();
  assert.equal(asks.length, 1, 'Play did not ask whether the user is speaking');
  assert.equal(asks[0]!.chat, 'chat');
  assert.equal(started, 0, 'Play sounded while the user was speaking');
  assert.equal(isFloorHolder(KEY), false, 'the floor was taken, so the mic stopped streaming');
  assert.equal(waitingMessage(KEY), 'm1');
  asks[0]!.answer();
  await settle();
  assert.equal(started, 1);
  assert.equal(isFloorHolder(KEY), true);
  assert.equal(waitingMessage(KEY), null);
  latest!.onended?.();
  await settle();
  latest!.onended?.();
  await settle();
  assert.equal(started, 3);
  assert.equal(asks.length, 1, 'it asked again between phrases it already had');
});

test('Resume waits for the user too', async () => {
  const asks = await page({ hold: false });
  replayMessage(KEY, 'm1');
  await settle();
  pausePlayback(KEY);
  await settle();
  const before = started;
  // a live reply, never replayed, has no grant: it is the pause that makes it ask
  resumePlayback(KEY);
  await settle();
  assert.equal(asks.length, 2);
  assert.equal(started, before + 1);
});

test('Resume of a live reply waits; the live reply itself starts without asking', async () => {
  const asks = await page();
  const identity = { sequence: 200_000, speechId: 't2#0', turnId: 't2', messageId: 'm2' };
  await admitSpeech({ conversationKey: KEY, identity, audio: 'AAAA', source: 'live', terminal: true });
  await settle();
  assert.equal(started, 1);
  assert.equal(asks.length, 0, 'the engine has already held a live phrase: no second question');
  pausePlayback(KEY);
  await settle();
  resumePlayback(KEY);
  await settle();
  assert.equal(asks.length, 1);
  assert.equal(started, 1, 'Resume sounded while the user was speaking');
  asks[0]!.answer();
  await settle();
  assert.equal(started, 2);
});

test('a jump on the speech line from a paused reply waits', async () => {
  const asks = await page({ hold: false });
  replayMessage(KEY, 'm1');
  await settle();
  pausePlayback(KEY);
  await settle();
  seekMessage(KEY, 'm1', 2);
  await settle();
  assert.equal(asks.length, 2);
});

for (const [name, press, left] of [
  ['Stop', () => stopPlayback(KEY), 'stopped'],
  ['the message’s Stop', () => { skipMessage(KEY, 'm1'); }, 'skipped'],
] as const) {
  test(`${name} during the wait ends it`, async () => {
    const asks = await page();
    replayMessage(KEY, 'm1');
    await settle();
    press();
    assert.equal(asks[0]!.aborted, true, 'the question was left open');
    assert.equal(waitingMessage(KEY), null);
    await settle();
    assert.equal(started, 0);
    assert.ok(states().every((state) => state === left), states().join());
  });
}

test('Pause during the wait holds the reply, and Resume asks again', async () => {
  const asks = await page();
  replayMessage(KEY, 'm1');
  await settle();
  pausePlayback(KEY);
  await settle();
  assert.equal(asks[0]!.aborted, true);
  assert.equal(states()[0], 'paused');
  assert.equal(started, 0);
  resumePlayback(KEY);
  await settle();
  assert.equal(asks.length, 2);
  asks[1]!.answer();
  await settle();
  assert.equal(started, 1);
});

test('leaving the chat during the wait ends it, and nothing sounds unseen', async () => {
  const asks = await page();
  replayMessage(KEY, 'm1');
  await settle();
  setFocusedConversation(OTHER);
  await settle();
  assert.equal(asks[0]!.aborted, true);
  assert.equal(started, 0);
});

test('a question the engine cannot answer never keeps Play silent', async () => {
  for (const end of [(ask: Ask) => ask.fail(), (ask: Ask) => ask.answer(404), (ask: Ask) => ask.answer(503)]) {
    const asks = await page();
    replayMessage(KEY, 'm1');
    await settle();
    end(asks[0]!);
    await settle();
    assert.equal(started, 1);
  }
});

test('pressing Play twice during the wait plays the message once', async () => {
  const asks = await page();
  replayMessage(KEY, 'm1');
  await settle();
  replayMessage(KEY, 'm1');
  await settle();
  for (const ask of asks) ask.answer();
  await settle();
  assert.equal(started, 1);
});
