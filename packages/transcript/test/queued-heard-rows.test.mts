// A spoken utterance that became Orca's queued card shows once, as the card
// (packages/transcript/src/orca-transcript.ts queuedHeardRows).
import assert from 'node:assert/strict';
import test from 'node:test';

import type { Turn } from '@/lib/domain/types';
import { queuedHeardRows } from '../src/orca-transcript.ts';

const row = (id: string, content: string, complete = true) =>
  ({ id, content, complete, speaker: 'operator', createdAt: new Date().toISOString() }) as unknown as Turn;
const card = (text: string, state = 'waiting') => ({ state, body: { blocks: [{ type: 'text', text }] } });

test('a heard row whose words a card holds is hidden, and stays hidden after the card leaves', () => {
  const hidden = new Set<string>();
  const heard = [row('h1', 'and then  run the tests'), row('h2', 'something else')];
  assert.deepEqual(queuedHeardRows(heard, [card('and then run the tests')], hidden).map((r) => r.id), ['h2']);
  assert.deepEqual(queuedHeardRows(heard, [], hidden).map((r) => r.id), ['h2'], 'no flash back before Orca\'s row');
  assert.deepEqual([...hidden], ['h1']);
});

test('nothing hides without a matching card; a row still being heard waits for its final; nothing new returns the same array', () => {
  const hidden = new Set<string>();
  const heard = [row('h1', 'and then run the tests', false)];
  assert.equal(queuedHeardRows(heard, [card('and then run the tests')], hidden), heard, 'unfinished: not yet');
  assert.equal(queuedHeardRows(heard, [], hidden), heard);
  assert.deepEqual(queuedHeardRows([row('h3', 'x')], [card('x', 'returned')], hidden), [], 'a returned card is where its words show too');
});
