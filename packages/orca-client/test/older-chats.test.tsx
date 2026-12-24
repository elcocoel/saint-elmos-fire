// Older chats are read when the user goes looking (older-chats.ts): one question at a time, none after the app said there is
// nothing older; and a chat open in a pane stays while its app still has it, though the tree doesn't.
import assert from 'node:assert/strict';
import test from 'node:test';

import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

import { readOlder, useKeptPanes, useOlderByWords } from '../src/older-chats.ts';

const settle = (ms = 0) => act(async () => { await new Promise((done) => setTimeout(done, ms)); });
const answer = (body: unknown, ok = true) => ({ ok, status: ok ? 200 : 503, json: async () => body }) as Response;

test('one question at a time, asked again only while there is more', async () => {
  const asked: string[] = [];
  let more = true;
  const fetcher = (async (url: string) => { asked.push(url); await new Promise((done) => setTimeout(done, 5)); return answer({ more }); }) as typeof fetch;
  await Promise.all([readOlder('codex', fetcher), readOlder('codex', fetcher)]);
  assert.deepEqual(asked, ['/api/chats/older?home=codex']);
  more = false;
  await readOlder('codex', fetcher);
  await readOlder('codex', fetcher);
  assert.equal(asked.length, 2, 'nothing older: no more questions');
  await readOlder('pi', (async () => { throw new Error('away'); }) as typeof fetch);
  await readOlder('pi', fetcher);
  assert.equal(asked.length, 3, 'one that failed is asked again');
});

test('words are looked for once the user pauses', async () => {
  const asked: string[] = [];
  const before = globalThis.fetch;
  globalThis.fetch = (async (url: string) => { asked.push(url); return answer({ more: true }); }) as typeof fetch;
  try {
    let looking = false;
    const Field = ({ words }: { words: string }) => { ({ looking } = useOlderByWords('codex', words)); return null; };
    let field!: TestRenderer.ReactTestRenderer;
    await act(async () => { field = TestRenderer.create(<Field words="" />); });
    for (const words of ['b', 'bl', 'blue car']) await act(async () => { field.update(<Field words={words} />); });
    assert.equal(looking, true, 'nothing is said to be missing before the app answered');
    await settle(350);
    assert.equal(looking, false);
    assert.deepEqual(asked, ['/api/chats/older?home=codex&find=blue%20car']);
    act(() => field.unmount());
  } finally { globalThis.fetch = before; }
});

test('Orca has every chat in the list: its words are not looked for further, and "no results" waits for nothing', async () => {
  const asked: string[] = [];
  const before = globalThis.fetch;
  globalThis.fetch = (async (url: string) => { asked.push(url); return answer({ more: false }); }) as typeof fetch;
  try {
    const said: boolean[] = [];
    const Field = () => { said.push(useOlderByWords('orca', 'blue car').looking); return null; };
    let field!: TestRenderer.ReactTestRenderer;
    await act(async () => { field = TestRenderer.create(<Field />); });
    await settle(350);
    assert.deepEqual([...new Set(said)], [false]);
    assert.deepEqual(asked, []);
    act(() => field.unmount());
  } finally { globalThis.fetch = before; }
});

test('a pane keeps an older chat until its app says it is gone', async () => {
  const asked: string[] = [];
  let fails = false;
  const before = globalThis.fetch;
  globalThis.fetch = (async (url: string) => { asked.push(url); return fails ? answer({}, false) : answer({ gone: ['codex~s:/closed'] }); }) as typeof fetch;
  try {
    let kept: ReadonlySet<string> = new Set();
    const Floor = ({ home, open, listed }: { home: string; open: string[]; listed: ReadonlySet<string> }) => { kept = useKeptPanes(home, open, listed); return null; };
    let floor!: TestRenderer.ReactTestRenderer;
    const none = new Set<string>();
    const open = ['codex~s:/new', 'codex~s:/old', 'codex~s:/closed', 'orca-chat'];
    const listed = new Set(['codex~s:/new']);
    await act(async () => { floor = TestRenderer.create(<Floor home="codex" open={open} listed={none} />); });
    await settle();
    assert.equal(kept.has('codex~s:/new'), true, 'before the list is there, everything stays');
    await act(async () => { floor.update(<Floor home="codex" open={open} listed={listed} />); });
    await settle();
    assert.deepEqual([...kept], ['codex~s:/old']);
    assert.equal(asked.length, 1);
    // Listed, then closed: it is asked for again.
    await act(async () => { floor.update(<Floor home="codex" open={open} listed={new Set([...listed, 'codex~s:/old'])} />); });
    await act(async () => { floor.update(<Floor home="codex" open={open} listed={listed} />); });
    await settle();
    assert.equal(asked.length, 2);
    fails = true;
    const pi = ['pi~s:/a'];
    await act(async () => { floor.update(<Floor home="pi" open={pi} listed={none} />); });
    await settle();
    assert.deepEqual([...kept], pi, 'an app that does not say keeps its chats open');
    await act(async () => { floor.update(<Floor home="orca" open={['orca-chat']} listed={none} />); });
    await settle();
    assert.deepEqual([...kept], [], "Orca's own tree has every open chat");
    const before = kept;
    await act(async () => { floor.update(<Floor home="orca" open={['orca-chat', 'another']} listed={new Set(['orca-chat'])} />); });
    assert.equal(kept, before, 'a pane that opens in Orca is no reason to sort the panes out');
    act(() => floor.unmount());
  } finally { globalThis.fetch = before; }
});
