import assert from 'node:assert/strict';
import test from 'node:test';
import { onViewChange, watchView } from '../src/view-changes';
import { fakeViewFeed } from './view-feed.fixture';

const wait = (ms = 0) => new Promise(resolve => setTimeout(resolve, ms));

test('one feed serves all views and reseeds them after a gap', async () => {
  const scope: Record<string, unknown> = {};
  const feed = fakeViewFeed(scope);
  const original = globalThis.window;
  globalThis.window = scope as unknown as Window & typeof globalThis;
  const homes: number[] = [];
  const themeChanges: unknown[] = [];
  let count = 0;
  let finish: (() => void) | undefined;
  const read = watchView('homes', async () => {
    const revision = ++count;
    if (revision === 1) await new Promise<void>(resolve => { finish = resolve; });
    return revision;
  }, value => homes.push(value));
  const off = onViewChange('themes', value => themeChanges.push(value));
  try {
    assert.equal(feed.count(), 1);
    await wait();
    feed.emit('homes');
    feed.emit('homes');
    finish?.();
    await wait();
    assert.deepEqual(homes, [2], 'a stale read is skipped and invalidations coalesce');
    feed.emit('themes', 'theme added');
    assert.deepEqual(themeChanges, [undefined, 'theme added']);
    assert.equal(count, 2, 'an unrelated topic leaves homes alone');
    feed.disconnect();
    await wait(550);
    assert.deepEqual(homes, [2, 3], 'the new stream asks for a fresh snapshot');
  } finally {
    off();
    read.stop();
    globalThis.window = original;
  }
  assert.equal(feed.count(), 0);
});

test('a topic that changes during every read still shows', async () => {
  const scope: Record<string, unknown> = {};
  const feed = fakeViewFeed(scope);
  const original = globalThis.window;
  globalThis.window = scope as unknown as Window & typeof globalThis;
  const homes: number[] = [];
  let count = 0;
  const read = watchView('homes', async () => {
    const revision = ++count;
    await wait();
    if (revision < 7) feed.emit('homes');
    return revision;
  }, value => homes.push(value));
  try {
    await wait(100);
    assert.deepEqual(homes, [2, 4, 6, 7], 'an overtaken answer is skipped once, never twice in a row');
  } finally {
    read.stop();
    globalThis.window = original;
  }
});

test('in the iPhone app, a line the Mac ended because it removed this phone is told to the app, and no other', async () => {
  const told: object[] = [];
  const scope: Record<string, unknown> = { webkit: { messageHandlers: { fireBox: { postMessage: (word: object) => told.push(word) } } } };
  const feed = fakeViewFeed(scope);
  const original = globalThis.window;
  globalThis.window = scope as unknown as Window & typeof globalThis;
  const off = onViewChange('phone', () => {});
  try {
    feed.disconnect({ code: 1006, reason: '' });
    await wait(550);
    assert.deepEqual(told, []);
    feed.disconnect({ code: 1008, reason: 'removed' });
    assert.deepEqual(told, [{ word: 'removed' }]);
  } finally {
    off();
    globalThis.window = original;
  }
});
