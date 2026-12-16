// A playback failure is never silent (a Replay stopped early and nothing anywhere said why). Every phrase the
// page can't play is reported to the engine's log through Fire's transport; a phrase someone asked to hear is fetched
// once more before its failure ends the message's replay, and then the reply shows Retry and the reason. Real
// authority, Fire's real transport against a stubbed `fetch`, stub audio (no sound).
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  __resetPlaybackAuthorityForTests,
  __setAudioContextForTests,
  admitSpeech,
  itemsForConversation,
  messagePhrases,
  replayMessage,
  setFocusedConversation,
} from '../lift/src/shared/voice-web/playback-authority.ts';
import { bindSpeechTransport, recoverConversationSpeech, resetSpeechRecovery } from '../lift/src/shared/voice-web/speech-recovery.ts';
import { createSpeechTransport } from '../lift/src/lib/voice/speech-transport.ts';
import { messagePlaybackState } from '../lift/src/lib/voice/message-playback.ts';

class FakeSource {
  buffer: unknown = null;
  onended: (() => void) | null = null;
  connect() {}
  start() { started.push(this); }
  stop() { this.onended?.(); }
}
let started: FakeSource[] = [];
/** Phrase index -> how many of its next decodes fail. */
const badDecodes = new Map<number, number>();
const context = {
  state: 'running',
  currentTime: 0,
  createBufferSource: () => new FakeSource(),
  createGain: () => ({ gain: { value: 1, cancelScheduledValues() {}, setTargetAtTime() {} }, connect() {}, disconnect() {} }),
  decodeAudioData: async (bytes: ArrayBuffer) => {
    const index = new Uint8Array(bytes)[0]!;
    const left = badDecodes.get(index) ?? 0;
    if (left > 0) {
      badDecodes.set(index, left - 1);
      throw new DOMException('Decoding failed', 'EncodingError');
    }
    return { duration: 1 };
  },
  destination: {},
  resume: async () => {},
} as unknown as AudioContext;
const settle = (ms = 1) => new Promise((resolve) => setTimeout(resolve, ms));
const realWarn = console.warn;

const KEY = 'door::chat';
const CHAT = 'chat';
const TURN = 't';
const BASE = 7 * 100_000;
const listed = Array.from({ length: 6 }, (_, i) => ({
  speechId: `${TURN}#${i}`, turnId: TURN, sequence: BASE + i, mime: 'audio/ogg; codecs=opus', bytes: 0, messageId: 'm',
}));

type Report = { reason: string; detail?: string; attempt: number; retrying: boolean; key: string; speechId?: string };

async function setUp() {
  __resetPlaybackAuthorityForTests();
  resetSpeechRecovery();
  started = [];
  badDecodes.clear();
  __setAudioContextForTests(context);
  setFocusedConversation(KEY);
  const asked: number[] = [];
  const reports: { url: string; body: Report }[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://door');
    if (init?.method === 'POST') {
      reports.push({ url: url.pathname, body: JSON.parse(String(init.body)) as Report });
      return new Response(null, { status: 204 });
    }
    const audio = /\/speech\/(.+)$/.exec(url.pathname);
    if (audio) {
      const index = Number(decodeURIComponent(audio[1]!).split('#')[1]);
      asked.push(index);
      return new Response(new Uint8Array([index]), { status: 200 });
    }
    const after = Number(url.searchParams.get('after_sequence'));
    return Response.json({ speech: listed.filter((e) => e.sequence > after) });
  }) as typeof fetch;
  const transport = createSpeechTransport('http://door/runtime-doors/chat');
  bindSpeechTransport(transport);
  await recoverConversationSpeech(transport, KEY, CHAT);
  console.warn = () => {};
  return { asked, reports };
}

async function playOut(): Promise<void> {
  for (let n = 0; n < 200; n += 1) {
    await settle();
    if (itemsForConversation(KEY).some((item) => item.state === 'playing')) started.at(-1)?.onended?.();
  }
}

test.afterEach(() => { console.warn = realWarn; });

test('a replayed phrase that fails once is fetched again, plays, and the first failure is in the log', async () => {
  const { asked, reports } = await setUp();
  badDecodes.set(3, 1);
  replayMessage(KEY, 'm');
  await playOut();
  assert.deepEqual(asked, [0, 1, 2, 3, 3, 4, 5], 'phrase 3 is asked for twice, and the replay goes on');
  assert.equal(started.length, 6, 'the whole message played');
  assert.equal(reports.length, 1);
  assert.equal(reports[0]!.url, `/api/sessions/${CHAT}/speech-failure`);
  assert.deepEqual({ ...reports[0]!.body, detail: undefined }, {
    reason: 'undecodable audio', attempt: 1, retrying: true, key: `${KEY}#seq:${BASE + 3}`, speechId: 't#3', detail: undefined,
  });
  assert.match(reports[0]!.body.detail!, /EncodingError: Decoding failed; 1 bytes/);
});

test('a phrase that fails twice ends the replay there, says why under the reply, and reads nothing after it', async () => {
  const { asked, reports } = await setUp();
  badDecodes.set(3, 2);
  replayMessage(KEY, 'm');
  await playOut();
  assert.equal(started.length, 3, 'phrases 0-2 played, then the replay ended');
  // Phrase 4 was already asked for (two ahead); phrase 5 never is: no read is started and cancelled on the way out.
  assert.deepEqual(asked, [0, 1, 2, 3, 3, 4]);
  assert.deepEqual(reports.map((r) => [r.body.attempt, r.body.retrying]), [[1, true], [2, false]]);
  const phrases = messagePhrases(KEY, 'm');
  assert.deepEqual(phrases.map((p) => p.state), ['completed', 'completed', 'completed', 'failed', 'skipped', 'skipped']);
  assert.deepEqual(messagePlaybackState(phrases), { state: 'failed', source: 'recovered', failure: 'undecodable audio' });
});

test('pressing Replay again gives the failed phrase its second try again', async () => {
  const { asked, reports } = await setUp();
  badDecodes.set(3, 2);
  replayMessage(KEY, 'm');
  await playOut();
  asked.length = 0;
  reports.length = 0;
  started = [];
  replayMessage(KEY, 'm');
  await playOut();
  assert.equal(started.length, 6, 'the second press played the whole message');
  assert.deepEqual(reports, []);
});

test('a live phrase that cannot be decoded is reported, not retried, and the reply speaks on', async () => {
  const { asked, reports } = await setUp();
  const bytes = (i: number) => Buffer.from([i]).toString('base64');
  for (const i of [0, 1, 2]) {
    await admitSpeech({ conversationKey: KEY, identity: { ...listed[i]! }, audio: bytes(i), source: 'live', terminal: true });
    await settle(5);
  }
  await playOut();
  assert.deepEqual(asked, [], 'live speech is not fetched again');
  assert.equal(started.length, 3);
  assert.deepEqual(reports, []);
  // Now one that fails: phrase 3 arrives live with bytes the context can't decode.
  badDecodes.set(3, 1);
  await admitSpeech({ conversationKey: KEY, identity: { ...listed[3]! }, audio: bytes(3), source: 'live', terminal: true });
  await admitSpeech({ conversationKey: KEY, identity: { ...listed[4]! }, audio: bytes(4), source: 'live', terminal: true });
  await playOut();
  assert.deepEqual(reports.map((r) => [r.body.speechId, r.body.reason, r.body.retrying]), [['t#3', 'undecodable audio', false]]);
  assert.equal(itemsForConversation(KEY).find((item) => item.identity.speechId === 't#4')?.state, 'completed');
});
