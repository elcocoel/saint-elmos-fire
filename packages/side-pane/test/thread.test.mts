import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mergeThreadItems, threadCommand } from '../src/thread';

const message = (itemId: string, sequence: number, text: string) => ({ itemId, sequence, kind: 'message', text });

test('older pages keep chronological order and preserve updates already shown', () => {
  const held = [message('2', 2, 'New wording'), message('3', 3, 'Later')];
  assert.deepEqual(mergeThreadItems([message('1', 1, 'Earlier'), message('2', 2, 'Old wording')], held),
    [message('1', 1, 'Earlier'), ...held]);
});

test('thread controls reject destructive, human-confirmed, and agent-writable commands', () => {
  const read = { name: 'home.read', family: 'chats', target: 'chat', effect: 'read', confirm: 'none',
    agency: false, support: { state: 'supported' } } as const;
  assert.equal(threadCommand([read], ['chats'], read.name, 'chat', 'read'), read);
  assert.equal(threadCommand([{ ...read, effect: 'write', agency: true }], ['chats'], read.name, 'chat', 'write'), undefined);
  assert.equal(threadCommand([{ ...read, confirm: 'human' }], ['chats'], read.name, 'chat', 'read'), undefined);
  assert.equal(threadCommand([{ ...read, effect: 'destructive' }], ['chats'], read.name, 'chat', 'write'), undefined);
});

test('thread selection uses the existing pane or reopens a chat that has left its tree', async () => {
  const { threadChatAction } = await import('../src/thread');
  const chats = [{ sessionId: 'live', selectable: true }, { sessionId: 'hidden', selectable: false }];
  assert.equal(threadChatAction('live', chats, true), 'select');
  assert.equal(threadChatAction('hidden', chats, true), 'reopen');
  assert.equal(threadChatAction('closed', chats, true), 'reopen');
  assert.equal(threadChatAction('closed', chats, false), undefined);
  assert.equal(threadChatAction(undefined, chats, true), undefined);
});
