// Replay after a live run that was cut short. The reply
// was spoken on select; its first three phrases played live, then the user switched chats. Replay under the reply played
// those three again and stopped: the engine was asked for #2, #3 and #4 only, twice. The page's speech list reader
// (speech-transport.ts) dropped each phrase's `messageId`, so the phrases the page knew only from the list belonged to
// the turn, not to the message, and Replay under the message never saw them. This runs Fire's real transport against
// a stubbed `fetch` (no engine, no sound).
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  __resetPlaybackAuthorityForTests,
  __setAudioContextForTests,
  admitSpeech,
  itemsForConversation,
  replayMessage,
  setFocusedConversation,
  speechMessageKey,
} from '../lift/src/shared/voice-web/playback-authority.ts';
import { bindSpeechTransport, recoverConversationSpeech, resetSpeechRecovery } from '../lift/src/shared/voice-web/speech-recovery.ts';
import { createSpeechTransport } from '../lift/src/lib/voice/speech-transport.ts';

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
  decodeAudioData: async () => ({ duration: 1 }),
  destination: {},
  resume: async () => {},
} as unknown as AudioContext;
const settle = (ms = 1) => new Promise((resolve) => setTimeout(resolve, ms));

const KEY = 'door::chat';
const CHAT = 'chat';
const TURN = 'legacy:claude:s:turn-lifecycle%3At';
const BASE = 105 * 100_000; // the turn's Orca sequence × the engine's phrase slots
// The turn: message A (commentary) is phrases 0-1, message B (the answer, with the numbered list) is 2-21.
const listed = Array.from({ length: 22 }, (_, i) => ({
  speechId: `${TURN}#${i}`, turnId: TURN, sequence: BASE + i, mime: 'audio/ogg; codecs=opus', bytes: 0,
  messageId: i <= 1 ? 'A' : 'B',
}));

/** The engine's two speech routes, as `fetch` sees them; returns the phrase indexes asked for. */
function engine(): number[] {
  const asked: number[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input), 'http://door');
    const audio = /\/speech\/(.+)$/.exec(url.pathname);
    if (audio) {
      asked.push(Number(decodeURIComponent(audio[1]!).split('#')[1]));
      return new Response(new Uint8Array([1, 2, 3]), { status: 200 });
    }
    const after = Number(url.searchParams.get('after_sequence'));
    return Response.json({ sessionId: CHAT, afterSequence: after, speech: listed.filter((e) => e.sequence > after) });
  }) as typeof fetch;
  return asked;
}

async function playOut(): Promise<void> {
  for (let n = 0; n < 400; n += 1) {
    await settle();
    if (itemsForConversation(KEY).some((item) => item.state === 'playing')) started.at(-1)?.onended?.();
  }
}

test("the speech list keeps each phrase's message, so Replay after a cut live run plays the whole message", async () => {
  __resetPlaybackAuthorityForTests();
  resetSpeechRecovery();
  started = [];
  __setAudioContextForTests(context);
  setFocusedConversation(KEY);
  const asked = engine();
  const transport = createSpeechTransport('http://door/runtime-doors/chat');
  bindSpeechTransport(transport);

  // On select the page reads the list: the whole turn, history.
  await recoverConversationSpeech(transport, KEY, CHAT);
  for (const item of itemsForConversation(KEY)) {
    const index = Number(item.identity.speechId!.split('#')[1]);
    assert.equal(speechMessageKey(item.identity), index <= 1 ? 'A' : 'B', `phrase ${index} lost its message`);
  }
  // Speak on select: phrases 2, 3 and 4 play live; the user switches chats while 4 sounds, and comes back.
  for (const i of [2, 3, 4]) {
    await admitSpeech({ conversationKey: KEY, identity: { ...listed[i]!, messageId: 'B' }, audio: 'AAAA', source: 'live', terminal: true });
    await settle(5);
    if (i < 4) { started.at(-1)?.onended?.(); await settle(5); }
  }
  setFocusedConversation('door::other');
  await settle(5);
  setFocusedConversation(KEY);

  started = [];
  asked.length = 0;
  assert.equal(replayMessage(KEY, 'B'), true);
  await playOut();
  assert.deepEqual(asked, Array.from({ length: 20 }, (_, i) => i + 2), 'Replay did not ask for the whole message');
  assert.equal(started.length, 20, 'Replay did not play the whole message');
});

test('Replay names phrases the page holds without their message, so it still plays the whole message', async () => {
  // Phrases the page learnt before it kept a phrase's message (or from any reader that drops it) belong to the turn;
  // Replay reads the engine's list and names them, so they play with their message.
  __resetPlaybackAuthorityForTests();
  resetSpeechRecovery();
  started = [];
  __setAudioContextForTests(context);
  setFocusedConversation(KEY);
  const asked = engine();
  const real = createSpeechTransport('http://door/runtime-doors/chat');
  const unnamed = { ...real, listSpeech: async (s: string, after: number) =>
    (await real.listSpeech(s, after)).map(({ messageId: _dropped, ...entry }) => entry) };
  bindSpeechTransport(unnamed);
  await recoverConversationSpeech(unnamed, KEY, CHAT);
  assert.ok(itemsForConversation(KEY).every((item) => item.identity.messageId === undefined));
  for (const i of [2, 3, 4]) {
    await admitSpeech({ conversationKey: KEY, identity: { ...listed[i]!, messageId: 'B' }, audio: 'AAAA', source: 'live', terminal: true });
    await settle(5);
    started.at(-1)?.onended?.();
    await settle(5);
  }
  bindSpeechTransport(real);
  started = [];
  asked.length = 0;
  assert.equal(replayMessage(KEY, 'B'), true);
  await playOut();
  assert.deepEqual(asked, Array.from({ length: 20 }, (_, i) => i + 2));
  // Only the replayed message's phrases are named; the other message's phrases are left as they were.
  assert.equal(itemsForConversation(KEY).filter((item) => speechMessageKey(item.identity) === TURN).length, 2);
});
