// Opening a chat reads its outline once: it was read three times as the chat arrived (no
// epoch, then its epoch, then its floor), each answer the same.
import assert from 'node:assert/strict';
import test from 'node:test';
import { outlineRead, type OutlineRead } from '../src/chat-navigator.ts';

test('the epoch becoming known or the floor moving keeps the read; a new message, chat or epoch reads again', async () => {
  let reads = 0;
  const read = () => { reads++; return Promise.resolve([]); };
  let last: OutlineRead | null = null;
  const step = (sessionId: string, userCount: number, epoch?: string) => { last = outlineRead(last, { sessionId, userCount, epoch }, read); return last; };
  step('a', 2); step('a', 2, 'e1'); step('a', 2, 'e1');
  assert.equal(reads, 1, 'one read while the chat arrives');
  step('a', 3, 'e1');
  assert.equal(reads, 2, 'a new user message reads again');
  step('a', 3, 'e2');
  assert.equal(reads, 3, 'another epoch reads again');
  step('b', 3, 'e2');
  assert.equal(reads, 4, 'another chat reads again');
  step('b', 3, undefined);
  assert.equal(reads, 5, 'an epoch that went away reads again');
});

test('a failed read is not kept', async () => {
  let reads = 0;
  const failing = () => { reads++; return Promise.reject(new Error('down')); };
  const first = outlineRead(null, { sessionId: 'a', userCount: 1, epoch: undefined }, failing);
  await first.run.catch(() => {});
  await new Promise((r) => setTimeout(r, 0));
  outlineRead(first, { sessionId: 'a', userCount: 1, epoch: 'e' }, failing).run.catch(() => {});
  assert.equal(reads, 2);
});
