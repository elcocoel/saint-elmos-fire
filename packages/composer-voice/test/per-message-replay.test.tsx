// Per-message Replay: Replay must play the message it sits under. The transcript drew one control per Orca turn and Replay played the whole turn from its first
// phrase; an Orca turn can hold several assistant messages. The engine now names each phrase's message (`messageId`,
// on media frames and in the speech list); the page keeps it and plays and skips one message at a time.
import assert from 'node:assert/strict';
import test from 'node:test';

import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

import {
  __resetPlaybackAuthorityForTests,
  __setAudioContextForTests,
  admitSpeech,
  itemsForConversation,
  replayMessage,
  setFocusResolver,
  setSpeechFetcher,
  skipMessage,
} from '../lift/src/shared/voice-web/playback-authority.ts';
import { decodeVoiceInboundEvent } from '../lift/src/shared/voice-web/voice-protocol.ts';
import { recoverConversationSpeech, resetSpeechRecovery } from '../lift/src/shared/voice-web/speech-recovery.ts';
import { useMessageSpeechPlayback } from '../lift/src/lib/voice/use-message-speech-playback.ts';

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
  decodeAudioData: async (bytes: ArrayBuffer) => ({ byteLength: bytes.byteLength, duration: 1, name: new Uint8Array(bytes)[0] }),
  destination: {},
  resume: async () => {},
} as unknown as AudioContext;
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const KEY = 'door::chat';
const SESSION = 'claude_chat';

/** One Claude turn: words, a tool call, more words. Three phrases over two messages, heard to the end. */
const PHRASES = [
  { sequence: 4_000_000, speechId: 'turn#0', turnId: 'turn', messageId: 'm1' },
  { sequence: 4_000_001, speechId: 'turn#1', turnId: 'turn', messageId: 'm2' },
  { sequence: 4_000_002, speechId: 'turn#2', turnId: 'turn', messageId: 'm2' },
];

async function heardTurn(): Promise<void> {
  __resetPlaybackAuthorityForTests();
  started = [];
  __setAudioContextForTests(context);
  setFocusResolver((key) => key === KEY);
  setSpeechFetcher(async () => new ArrayBuffer(8)); // Replay renders again: it asks the engine
  for (const identity of PHRASES) {
    await admitSpeech({ conversationKey: KEY, identity, audio: 'AAAA', source: 'live', terminal: true });
    await settle();
    started.at(-1)?.onended?.();
    await settle();
  }
}

const stateOf = (speechId: string) => String(itemsForConversation(KEY).find((i) => i.identity.speechId === speechId)?.state);

test("a media frame's message rides into its speech identity", () => {
  const event = decodeVoiceInboundEvent({
    event: 'media', mime: 'audio/ogg', audio: 'AAAA', generation: 3,
    speechId: 'turn#1', speechSequence: 4_000_001, turnId: 'turn', messageId: 'm2',
  });
  assert.equal(event.event, 'media');
  assert.deepEqual((event as { speech?: unknown }).speech, {
    sequence: 4_000_001, speechId: 'turn#1', turnId: 'turn', messageId: 'm2', generation: 3,
  });
  const plain = decodeVoiceInboundEvent({ event: 'media', mime: 'audio/ogg', audio: 'AAAA', turnId: 'turn' });
  assert.deepEqual((plain as { speech?: unknown }).speech, { turnId: 'turn' });
});

test("Replay under a message plays that message's phrases and none of the rest of its turn", async () => {
  await heardTurn();
  started = [];
  assert.equal(replayMessage(KEY, 'm2'), true);
  await settle();
  assert.equal(stateOf('turn#1'), 'playing', 'the message under the control does not start with its own first phrase');
  assert.equal(stateOf('turn#0'), 'completed', "the turn's first message was played again");
  started.at(-1)?.onended?.();
  await settle();
  assert.equal(stateOf('turn#2'), 'playing', "the message's second phrase did not follow");
  started.at(-1)?.onended?.();
  await settle();
  assert.equal(started.length, 2, 'more than the message was played');

  started = [];
  assert.equal(replayMessage(KEY, 'm1'), true);
  await settle();
  assert.equal(stateOf('turn#0'), 'playing');
  started.at(-1)?.onended?.();
  await settle();
  assert.equal(started.length, 1, 'Replay of the first message ran on into the second');
});

test('Skip under a message skips that message only', async () => {
  await heardTurn();
  replayMessage(KEY, 'm2');
  await settle();
  assert.equal(skipMessage(KEY, 'm2'), true);
  assert.equal(stateOf('turn#1'), 'skipped');
  assert.equal(stateOf('turn#2'), 'skipped');
  assert.equal(stateOf('turn#0'), 'completed');
});

test("recovery keeps each listed phrase's message", async () => {
  __resetPlaybackAuthorityForTests();
  resetSpeechRecovery();
  __setAudioContextForTests(context);
  setFocusResolver(() => false);
  const transport = {
    listSpeech: async () => PHRASES.map((p) => ({ ...p, mime: 'audio/ogg', bytes: 0 })),
    fetchSpeech: async () => new ArrayBuffer(4),
  };
  setSpeechFetcher(null);
  assert.equal(await recoverConversationSpeech(transport, KEY, SESSION), 3);
  assert.deepEqual(
    itemsForConversation(KEY).map((i) => [i.identity.speechId, i.identity.messageId]),
    [['turn#0', 'm1'], ['turn#1', 'm2'], ['turn#2', 'm2']],
  );
});

test("the transcript's controls are per message; a phrase without a message is its turn's, as in Fire", async () => {
  await heardTurn();
  await admitSpeech({
    conversationKey: KEY,
    identity: { sequence: 5_000_000, speechId: 'old#0', turnId: 'old' },
    source: 'recovered',
    terminal: true,
  });
  let seen: Record<string, { state: string }> = {};
  function Probe() {
    seen = useMessageSpeechPlayback(KEY).speechPlaybackByTurn as Record<string, { state: string }>;
    return null;
  }
  let renderer: TestRenderer.ReactTestRenderer | undefined;
  act(() => { renderer = TestRenderer.create(React.createElement(Probe)); });
  assert.deepEqual(Object.keys(seen).sort().join(','), 'm1,m2,old');
  assert.equal(String(seen.m2?.state), 'played');
  act(() => renderer?.unmount());
});
