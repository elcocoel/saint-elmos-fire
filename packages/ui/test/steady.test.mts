// keepSame (steady.ts): an unchanged part of new data stays the earlier object; a changed part, and the paths to it, are new.
import assert from 'node:assert/strict';
import test from 'node:test';
import { keepSame } from '../src/steady.ts';

test('equal data gives back the earlier object, at every depth', () => {
  const a = { projects: [{ id: 'p', workspaces: [{ id: 'w', chats: [{ id: 'c', state: 'idle' }] }] }] };
  const b = structuredClone(a);
  assert.equal(keepSame(a, b), a);
});

test('a changed chat: new along its path, every other part the earlier object', () => {
  const a = { projects: [{ id: 'p', workspaces: [{ id: 'w', chats: [{ id: 'c', state: 'idle' }, { id: 'd', state: 'idle' }] }, { id: 'v', chats: [] }] }] };
  const b = structuredClone(a);
  b.projects[0].workspaces[0].chats[1].state = 'working';
  const kept = keepSame(a, b);
  assert.notEqual(kept, a);
  assert.equal(kept.projects[0].workspaces[0].chats[1].state, 'working');
  assert.notEqual(kept.projects[0].workspaces[0], a.projects[0].workspaces[0]);
  assert.equal(kept.projects[0].workspaces[0].chats[0], a.projects[0].workspaces[0].chats[0], 'the unchanged chat');
  assert.equal(kept.projects[0].workspaces[1], a.projects[0].workspaces[1], 'the unchanged workspace');
});

test('added or removed keys and items count as changes; other objects compare by identity', () => {
  assert.notEqual(keepSame({ a: 1 }, { a: 1, b: 2 }).b, undefined);
  const prev = { a: 1, b: 2 };
  assert.notEqual(keepSame(prev, { a: 1 }), prev);
  const list = [1, 2];
  assert.notEqual(keepSame(list, [1, 2, 3]), list);
  const map = new Map([[1, 1]]);
  const next = { m: new Map([[1, 1]]) };
  assert.equal(keepSame({ m: map }, next).m, next.m, 'a Map is not compared by content');
  assert.equal(keepSame(undefined, next), next);
});
