// Replay plays the whole message, rendered fresh: "The replay should replay the entire message
// and re-render it ... There's no reason to couple that with what played live." A long message spoke phrases 0-6 live;
// the turn settled and the engine never sent 7-17 (commentary). Replay played only 0-6, because it played what the page
// had kept from the live run. Replay now asks the engine for every phrase of the message and renders each again.
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  __resetPlaybackAuthorityForTests,
  __setAudioContextForTests,
  admitSpeech,
  itemsForConversation,
  replayMessage,
  setFocusResolver,
  settleTurn,
} from '../lift/src/shared/voice-web/playback-authority.ts';
import {
  bindSpeechTransport,
  recoverConversationSpeech,
  resetSpeechRecovery,
  type SpeechManifestEntry,
  type SpeechTransport,
} from '../lift/src/shared/voice-web/speech-recovery.ts';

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
const SESSION = 'chat';
const BASE = 4200; // the turn's speech sequence base (engine: turn sequence × phrase slots)

// The engine's list for turn t: message m1 is phrases 0-17, message m2 (the answer) is phrase 18.
const entry = (index: number): SpeechManifestEntry => ({
  speechId: `t#${index}`, turnId: 't', sequence: BASE + index, mime: 'audio/ogg', bytes: 0,
  messageId: index <= 17 ? 'm1' : 'm2',
});
const identity = (index: number) => {
  const { speechId, turnId, sequence, messageId } = entry(index);
  return { speechId, turnId, sequence, messageId: messageId! };
};

function engine(listed: () => number[]) {
  const fetched: string[] = [];
  const lists: number[] = [];
  const transport: SpeechTransport = {
    listSpeech: async (_session, after) => {
      lists.push(after);
      return listed().map(entry).filter((e) => e.sequence > after);
    },
    fetchSpeech: async (_session, speechId) => {
      fetched.push(speechId);
      return new ArrayBuffer(8);
    },
  };
  bindSpeechTransport(transport);
  return { fetched, lists, transport };
}

async function hearLive(index: number): Promise<void> {
  await admitSpeech({ conversationKey: KEY, identity: identity(index), audio: 'AAAA', source: 'live', terminal: true });
  await settle();
  started.at(-1)?.onended?.();
  await settle();
}

async function playOut(): Promise<void> {
  for (let n = 0; n < 200; n += 1) {
    await settle(1);
    const sounding = itemsForConversation(KEY).find((item) => item.state === 'playing');
    if (sounding) started.at(-1)?.onended?.();
    if (!itemsForConversation(KEY).some((item) => ['playing', 'ready', 'queued', 'fetching'].includes(item.state))) {
      if (n > 5) return;
    }
  }
}

function setUp() {
  __resetPlaybackAuthorityForTests();
  resetSpeechRecovery();
  started = [];
  __setAudioContextForTests(context);
  setFocusResolver((key) => key === KEY);
}

test('Replay asks the engine for every phrase of the message, not only those heard live', async () => {
  setUp();
  // While the turn runs, the engine lists only what it has spoken; once it ends, all 19.
  let ended = false;
  const transport = engine(() => Array.from({ length: ended ? 19 : 7 }, (_, n) => n));
  for (let n = 0; n <= 6; n += 1) await hearLive(n);
  // An output end mid-turn: the page's recovery reads the list (0-6) and its cursor stands at phrase 6.
  await recoverConversationSpeech(transport.transport, KEY, SESSION);
  ended = true;
  await hearLive(18); // the answer, heard live
  settleTurn(KEY, 't', 'm2'); // phrases 7-17 were commentary: the engine never sent them
  const engineSide = transport;

  for (const press of [1, 2]) {
    engineSide.fetched.length = 0;
    started = [];
    assert.equal(replayMessage(KEY, 'm1'), true);
    await playOut();
    assert.deepEqual(
      engineSide.fetched,
      Array.from({ length: 18 }, (_, n) => `t#${n}`),
      `press ${press}: Replay did not render the whole message`,
    );
    assert.equal(started.length, 18, `press ${press}: Replay did not play the whole message`);
  }
});

test('Replay renders a phrase again whatever happened to it live: failed, or never sent', async () => {
  setUp();
  let live = true;
  const engineSide = engine(() => (live ? [0] : [0, 1, 2]));
  await recoverConversationSpeech(engineSide.transport, KEY, SESSION);
  const fetchSpeech = engineSide.transport.fetchSpeech;
  engineSide.transport.fetchSpeech = async () => null; // the live read of phrase 1 fails
  await hearLive(0);
  await admitSpeech({ conversationKey: KEY, identity: identity(1), source: 'live', terminal: true });
  await settle(5);
  assert.equal(itemsForConversation(KEY).find((item) => item.identity.speechId === 't#1')?.state, 'failed');
  engineSide.transport.fetchSpeech = fetchSpeech;
  live = false; // phrase 2 was never sent live
  started = [];
  engineSide.fetched.length = 0;
  assert.equal(replayMessage(KEY, 'm1'), true);
  await playOut();
  assert.deepEqual(engineSide.fetched, ['t#0', 't#1', 't#2']);
  assert.equal(started.length, 3);
});
