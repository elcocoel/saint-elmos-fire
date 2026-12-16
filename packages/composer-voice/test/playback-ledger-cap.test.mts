// Play and Replay on every reply. Fire's playback authority bounds a
// conversation's ledger at 200 items and, past that, removed its oldest FINISHED items. In a long chat the
// recovered history (never played, so never finished) fills the cap, and from then on every reply heard live was
// removed on the next admission, taking its Play/Replay with it; the recovery cursor never brought it back.
// Now a finished item with a durable name keeps its place and only its decoded audio goes past the bound; Replay
// fetches it again (the door's speech route renders it from the chat's text).
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  __resetPlaybackAuthorityForTests,
  __setAudioContextForTests,
  admitSpeech,
  itemsForConversation,
  replayTurn,
  setFocusResolver,
  setSpeechFetcher,
} from '../lift/src/shared/voice-web/playback-authority.ts';

class FakeSource {
  buffer: unknown = null;
  onended: (() => void) | null = null;
  connect() {}
  start() { live.push(this); }
  stop() { this.onended?.(); }
}
let live: FakeSource[] = [];
const context = {
  state: 'running',
  currentTime: 0,
  createBufferSource: () => new FakeSource(),
  createGain: () => ({ gain: { value: 1, cancelScheduledValues() {}, setTargetAtTime() {} }, connect() {}, disconnect() {} }),
  decodeAudioData: async (bytes: ArrayBuffer) => ({ byteLength: bytes.byteLength, duration: 1 }),
  destination: {},
  resume: async () => {},
} as unknown as AudioContext;
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const KEY = 'door::chat';

async function longChatThenHeard(replies: string[]) {
  __resetPlaybackAuthorityForTests();
  live = [];
  __setAudioContextForTests(context);
  setFocusResolver((key) => key === KEY);
  // The long chat's history, recovered on load: 210 phrases of 70 older replies (ready, never played).
  for (let i = 0; i < 210; i += 1) {
    await admitSpeech({
      conversationKey: KEY,
      identity: { sequence: 1000 + i, speechId: `old#${i}`, turnId: `old-${Math.floor(i / 3)}` },
      source: 'recovered',
      terminal: true,
    });
  }
  // Replies spoken live and heard to their end.
  for (const [n, turnId] of replies.entries()) {
    await admitSpeech({
      conversationKey: KEY,
      identity: { sequence: 5000 + n, speechId: `${turnId}#0`, turnId },
      audio: 'AAAA',
      source: 'live',
      terminal: true,
    });
    await settle();
    live.at(-1)?.onended?.();
    await settle();
  }
}

const turns = () => new Set(itemsForConversation(KEY).map((item) => item.identity.turnId));

test('every reply heard in a long chat keeps its speech (its Play/Replay)', async () => {
  await longChatThenHeard(['new-1', 'new-2', 'new-3']);
  const kept = turns();
  const lost = ['new-1', 'new-2', 'new-3'].filter((turnId) => !kept.has(turnId));
  assert.equal(lost.join(','), '', 'a reply heard live lost its speech items');
  assert.ok(kept.has('old-0') && kept.has('old-69'), 'the recovered history is kept too');
});

test('a reply whose audio was released past the bound replays by fetching it again', async () => {
  // 205 replies heard live: more decoded audio than the bound keeps, so the oldest reply's audio is released.
  await longChatThenHeard(Array.from({ length: 205 }, (_, n) => `r-${n}`));
  const oldest = () => itemsForConversation(KEY).find((entry) => entry.identity.turnId === 'r-0');
  assert.ok(oldest(), 'the oldest reply keeps its place');
  assert.equal(oldest()?.buffer, null, 'its decoded audio was released');
  assert.equal(itemsForConversation(KEY).find((entry) => entry.identity.turnId === 'r-204')?.buffer, null, 'the newest kept no copy either');
  const fetched: string[] = [];
  setSpeechFetcher(async (item) => {
    fetched.push(String(item.identity.speechId));
    return new ArrayBuffer(8);
  });
  assert.equal(replayTurn(KEY, 'r-0'), true);
  await settle();
  await settle();
  assert.deepEqual(fetched, ['r-0#0']);
  assert.equal(String(oldest()?.state), 'playing');
});
