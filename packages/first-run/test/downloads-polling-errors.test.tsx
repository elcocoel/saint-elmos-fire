// The downloads list follows the engine's change feed and reads the list again on each change. A failed read (an opaque
// 500, then offline) leaves the rows as they were and says nothing new; the next change's read lands. A snapshot the
// engine pushes needs no read. Unmounting closes the feed.
import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { fakeViewFeed } from '../../ui/test/view-feed.fixture';

const scope = globalThis as Record<string, unknown>;
scope.window ??= globalThis;
const feed = fakeViewFeed(scope);
const { useDownloads } = await import('../src/DownloadsList.tsx');

const row = (state: string, bytesDone = 1) => ({ id: 'chatterbox', state, bytesDone, bytesTotal: 10 });

test('a failed read is skipped, the list stays, and the next change lands; a pushed snapshot needs no read', { timeout: 15_000 }, async () => {
  let answer: 'downloading' | '500' | 'offline' | 'ready' = 'downloading';
  let calls = 0;
  const fetcher = (async () => {
    calls += 1;
    if (answer === '500') return new Response('Internal Server Error', { status: 500 });
    if (answer === 'offline') throw new TypeError('Failed to fetch');
    return new Response(JSON.stringify([answer === 'ready' ? row('ready', 10) : row('downloading', 3)]));
  }) as never;
  let hook!: ReturnType<typeof useDownloads>;
  function Harness() {
    hook = useDownloads({ fetcher });
    return null;
  }
  const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
  let renderer!: TestRenderer.ReactTestRenderer;
  await act(async () => { renderer = TestRenderer.create(<Harness />); });
  await settle();
  assert.equal(hook.rows[0]?.state, 'downloading');
  assert.equal(feed.count(), 1, 'one feed for the page');

  let before = calls;
  answer = '500';
  feed.emit('downloads');
  await settle();
  assert.equal(calls, before + 1);
  assert.equal(hook.rows[0]?.state, 'downloading', 'an opaque 500 leaves the row as it was');

  before = calls;
  answer = 'offline';
  feed.emit('downloads');
  await settle();
  assert.equal(calls, before + 1);
  assert.equal(hook.rows[0]?.state, 'downloading', 'offline leaves it too');

  answer = 'ready';
  feed.emit('downloads');
  await settle();
  assert.equal(hook.rows[0]?.state, 'ready', 'and the next answer lands');

  const settled = calls;
  feed.emit('downloads', [row('queued', 0)]);
  await settle();
  assert.equal(calls, settled, 'a snapshot the engine pushed needs no read');
  assert.equal(hook.rows[0]?.state, 'queued');
  await act(async () => renderer.unmount());
  assert.equal(feed.count(), 0, 'the feed closes with the last list');
});
