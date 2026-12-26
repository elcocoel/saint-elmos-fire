// Whether the voice is ready is the engine's one answer: the page reads it once for every place, again as the downloads
// move, and works nothing out from their rows.
import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { fakeViewFeed } from '../../ui/test/view-feed.fixture';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const scope = globalThis as Record<string, unknown>;
scope.window ??= globalThis;
const feed = fakeViewFeed(scope);
const { useVoiceNews, useVoiceReadyFeed, voiceNews } = await import('../src/voice-ready.ts');

const answer = (over: object = {}) => ({ voice: { id: 'chatterbox', name: 'Better' }, state: 'downloading', percent: 40, secondsLeft: null,
  error: null, retry: [], works: null, adding: null, ...over }) as never;
const settle = (ms = 20) => act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); });

test('a voice that is simply here, or that nobody asked for, is no news', () => {
  assert.equal(voiceNews(null), null);
  assert.equal(voiceNews(answer({ state: 'missing' })), null);
  assert.equal(voiceNews(answer({ state: 'ready', percent: null }), null), null);
  assert.equal(voiceNews(answer({ state: 'ready', percent: null }), 'kitten'), null, 'another voice was waited for');
  assert.equal(voiceNews(answer({ state: 'ready', percent: null }), 'chatterbox')?.state, 'ready');
});

test('one read for the page, for the voice picked, again when the downloads move; a gap keeps what was known', { timeout: 15_000 }, async () => {
  let now: unknown = answer();
  const asked: string[] = [];
  const fetcher = (async (path: string) => {
    asked.push(path);
    if (now === 'offline') throw new TypeError('Failed to fetch');
    return Response.json(now);
  }) as never;
  let news: ReturnType<typeof useVoiceNews> = null;
  let refused: Record<string, string> = {};
  function Page() { useVoiceReadyFeed('chatterbox_unified_pvad', { fetcher, refused }); return null; }
  function Card() { news = useVoiceNews(); return null; }
  let view!: TestRenderer.ReactTestRenderer;
  await act(async () => { view = TestRenderer.create(<><Page /><Card /><Card /></>); });
  await settle();
  assert.deepEqual(asked, ['/api/voice-boxes/ready?pipeline=chatterbox_unified_pvad']);
  assert.equal(news!.percent, 40);
  now = answer({ percent: 55 });
  for (let i = 0; i < 20; i++) feed.emit('downloads', []);
  await settle(1_100);
  assert.equal(asked.length, 2, 'twenty changes in a moment are one read');
  assert.equal(news!.percent, 55);
  now = 'offline';
  feed.emit('downloads', []);
  await settle(1_100);
  assert.equal(news!.percent, 55);
  // The engine refused to start it: it is in no row of the queue, and the card says so.
  now = answer({ state: 'missing', percent: null, retry: ['chatterbox'] });
  refused = { chatterbox: 'There is no room.' };
  feed.emit('downloads', []);
  await settle(1_100);
  assert.deepEqual([news!.state, news!.error], ['failed', 'There is no room.']);
  await act(async () => view.unmount());
});
