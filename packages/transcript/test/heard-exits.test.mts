// Unsent words live only at the live edge. Every heard state has a way out: the walk below takes each
// state in HEARD_EXITS and drives every exit it names through the real functions, so a new state, or a state that
// loses its exits, fails here instead of hanging at the live edge (the first case: a line still "listening" after
// the mic was muted, forever).
import assert from 'node:assert/strict';
import test from 'node:test';

import type { ItemView } from '@elmo/orca-client/companion-api.ts';
import type { Turn } from '@/lib/domain/types.ts';
import {
  HEARD_EXITS,
  HEARD_STALL_MS,
  HEARD_UNMATCHED_MS,
  discardHeardRow,
  endHeardRows,
  expireHeardRows,
  heardOf,
  joinHeldRows,
  joinedMessage,
  matchHeardRows,
  nextHeardExpiry,
  pinHeardRows,
  placeHeardRows,
  resolvedHeard,
  speechEndedRows,
  speechStartedRows,
  waitingRows,
  withHeard,
  type Heard,
  type HeardState,
  type HeardTurn,
} from '../src/orca-transcript.ts';

const T0 = Date.parse('2026-12-12T10:50:10.000Z');
function row(key: string, content: string, heard: Heard, complete = heard.state !== 'listening'): Turn {
  return { id: `optimistic:${key}`, speaker: 'operator', content, createdAt: new Date(T0).toISOString(), source: 'voice',
    complete, heard } as unknown as Turn;
}
const user = (itemId: string, text: string, sequence: number): ItemView =>
  ({ itemId, sequence, kind: 'message', role: 'user', text, turnItemId: null, observedAt: T0 + 1000 }) as unknown as ItemView;
const stateOf = (rows: readonly Turn[], id: string) => heardOf(rows.find((r) => r.id === id) as Turn)?.state;
const gone = (rows: readonly Turn[], id: string) => !rows.some((r) => r.id === id);

/** Each named exit, driven through the functions; true when the row left its state (or left the rows). */
const EXITS: Record<string, (state: HeardState) => boolean> = {
  // listening
  final: () => {
    const rows = [row('a', 'What are the best', { state: 'listening' })];
    const next = withHeard(rows, 'optimistic:a', (r) => ({ ...r, complete: true, heard: { state: 'sending', finishedAt: T0 } }) as HeardTurn);
    return stateOf(next, 'optimistic:a') === 'sending';
  },
  mute: () => {
    // The engine ends the utterance (hold_heard) and its outcome resolves the row: Not sent, waiting by its key.
    const rows = [row('a', 'What are the best', { state: 'listening' })];
    const next = withHeard(rows, 'optimistic:a', (r) => resolvedHeard(r, { state: 'unsent', key: 'a' }));
    return stateOf(next, 'optimistic:a') === 'unsent';
  },
  'session end': () => stateOf(endHeardRows([row('a', 'What are the best', { state: 'listening' })], 'Voice off'), 'optimistic:a') === 'unsent',
  'stall after speech end': () => {
    const rows = speechEndedRows([row('a', 'What are the best', { state: 'listening' })], T0);
    return nextHeardExpiry(rows) === T0 + HEARD_STALL_MS
      && stateOf(expireHeardRows(rows, T0 + HEARD_STALL_MS), 'optimistic:a') === 'unsent';
  },
  // sending, sent
  'Orca row': (state) => {
    const rows = [row('a', 'deploy the build', { state, finishedAt: T0 })];
    return gone(matchHeardRows(rows, [user('u1', 'deploy the build', 1)], new Map()).kept, 'optimistic:a');
  },
  sent: () => stateOf(withHeard([row('a', 'x', { state: 'sending', finishedAt: T0 })], 'optimistic:a',
    (r) => resolvedHeard(r, { state: 'sent', finishedAt: T0 })), 'optimistic:a') === 'sent',
  'unsent outcome': () => stateOf(withHeard([row('a', 'x', { state: 'sending', finishedAt: T0 })], 'optimistic:a',
    (r) => resolvedHeard(r, { state: 'unsent', key: 'a', reason: 'Approval open' })), 'optimistic:a') === 'unsent',
  'unmatched timer': (state) => {
    const rows = [row('a', 'deploy the build', { state, finishedAt: T0 })];
    return stateOf(expireHeardRows(rows, T0 + HEARD_UNMATCHED_MS), 'optimistic:a') === 'unsent';
  },
  // answered: a record of the answer, in history where it was resolved
  'record in history': () => {
    const answered = row('a', 'yes', { state: 'answered', reason: 'Approved' });
    const items = [user('u1', 'hi', 1), user('u2', 'later', 5)];
    const placed = placeHeardRows([{ id: 'u1' } as Turn, { id: 'u2' } as Turn], pinHeardRows([answered], items.slice(0, 1), new Map()), items);
    return placed.map((r) => r.id).join() === 'u1,optimistic:a,u2';
  },
  // unsent
  Send: () => stateOf(withHeard([row('a', 'x', { state: 'unsent', key: 'a' })], 'optimistic:a',
    (r) => ({ ...r, heard: { state: 'sending', finishedAt: T0 } }) as HeardTurn), 'optimistic:a') === 'sending',
  Discard: () => gone(discardHeardRow([row('a', 'x', { state: 'unsent', key: 'a' })], 'optimistic:a'), 'optimistic:a'),
  'join spoken': () => gone(joinHeldRows([row('a', 'Yeah.', { state: 'unsent', key: 'a', held: 'a' })], 'optimistic:b', "Yeah, let's go.",
    ['optimistic:a']), 'optimistic:a'),
  'join typed': () => gone(joinHeldRows([row('a', 'What are the best', { state: 'unsent', key: 'a' })], 'typed:t',
    'What are the best, how?', ['optimistic:a'], T0, 'text'), 'optimistic:a'),
};

test('every heard state has a way out, and every way out works', () => {
  const states: HeardState[] = ['listening', 'sending', 'sent', 'answered', 'unsent'];
  assert.deepEqual(Object.keys(HEARD_EXITS).sort(), [...states].sort(), 'HEARD_EXITS names every state');
  for (const state of states) {
    const exits = HEARD_EXITS[state];
    assert.ok(exits.length > 0, `${state}: no way out`);
    for (const exit of exits) {
      const drive = EXITS[exit];
      assert.ok(drive, `${state}: "${exit}" is not driven by this walk`);
      assert.ok(drive(state), `${state}: "${exit}" does not take the row out`);
    }
  }
});

test('the first case: the mic muted mid-sentence, then nothing: the line never stays listening once the speech ended', () => {
  const listening = [row('best', 'What are the best', { state: 'listening' })];
  // Muting stops the frames: no speech_end arrives, and no clock on partials alone ends the line (one would cut a long
  // sentence: partials come once per pause). The mute itself ends it (the engine's hold_heard; the VM's own test).
  assert.equal(nextHeardExpiry(listening), null);
  // Once the engine said the speech ended, a final is due; none within HEARD_STALL_MS: Not sent, waiting by its key.
  const ended = speechEndedRows(listening, T0);
  assert.equal(stateOf(expireHeardRows(ended, T0 + HEARD_STALL_MS - 1), 'optimistic:best'), 'listening');
  const out = expireHeardRows(ended, T0 + HEARD_STALL_MS);
  assert.deepEqual([heardOf(out[0]!)?.state, heardOf(out[0]!)?.key, out[0]!.content], ['unsent', 'best', 'What are the best']);
  // More speech stops the clock: a sentence still being spoken is never cut.
  assert.equal(nextHeardExpiry(speechStartedRows(ended)), null);
});

test('a Not sent row lives only at the live edge: after the last item of its chat, never in history', () => {
  const unsent = row('a', 'please ship it', { state: 'unsent', key: 'a', reason: 'Orca is not reachable', after: 1 });
  const items = [user('u1', 'hi', 1), user('u2', 'later', 5)];
  const pinned = pinHeardRows([unsent], items, new Map());
  assert.equal(pinned[0], unsent, 'never pinned into history');
  const placed = placeHeardRows([{ id: 'u1' } as Turn, { id: 'u2' } as Turn], pinned, items);
  assert.deepEqual(placed.map((r) => r.id), ['u1', 'u2', 'optimistic:a']);
});

test('the waiting words, oldest first, go in front of the next message as one', () => {
  const rows = [
    row('a', 'What are the best', { state: 'unsent', key: 'a' }),
    row('s', 'sent already', { state: 'sent', finishedAt: T0 }),
    row('b', 'Yeah.', { state: 'unsent', key: 'b', held: 'b' }),
  ];
  const waiting = waitingRows(rows);
  assert.deepEqual(waiting.map((r) => r.id), ['optimistic:a', 'optimistic:b']);
  assert.equal(joinedMessage(waiting.map((r) => r.content), 'How do I cache this?'), 'What are the best, yeah, how do I cache this?');
  // The joined row shows as the waiting rows leave, in one change.
  const joined = joinHeldRows(rows, 'typed:t', 'What are the best, yeah, how do I cache this?', waiting.map((r) => r.id), T0, 'text');
  assert.deepEqual(joined.map((r) => `${r.id}=${r.content}`), [
    'optimistic:s=sent already', 'typed:t=What are the best, yeah, how do I cache this?']);
  assert.equal((joined[1] as Turn).source, 'text');
});

test('joinedMessage matches the engine\'s joined_message', () => {
  // The cases of engine/tests/test_voice_held.py test_held_words_go_in_front_as_one_message.
  const cases: [string[], string, string][] = [
    [['Yeah.'], "Let's do the lists.", "Yeah, let's do the lists."],
    [['Yeah.'], "let's do the lists", "Yeah, let's do the lists"],
    [['Yeah'], "Let's go.", "Yeah, let's go."],
    [['Yeah.', 'Okay.'], "Let's go.", "Yeah, okay, let's go."],
    [['Really?'], "That's odd.", "Really? That's odd."],
    [['Wait!'], 'Not that one.', 'Wait! Not that one.'],
    [['Yeah.'], 'I think so.', 'Yeah, I think so.'],
    [['Yeah.'], "I'm in.", "Yeah, I'm in."],
    [['Yeah.'], 'OK then.', 'Yeah, OK then.'],
    [['...'], "Let's go.", "Let's go."],
  ];
  for (const [words, text, joined] of cases) assert.equal(joinedMessage(words, text), joined, JSON.stringify(words));
});
