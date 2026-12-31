import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ChatOptionStore } from '../src/chat-option-store';
import type { ChatSettingsOptions } from '../src/chat-settings';

function options(model: string): ChatSettingsOptions {
  return { sessionId: 'codex_test', model, effort: null, fastMode: null, context: null, models: [] };
}

test('mounted consumers share an options read and ask for model choices on demand', async () => {
  const reads: boolean[] = [];
  const store = new ChatOptionStore(async (_, catalog) => {
    reads.push(catalog);
    return options('current');
  });
  const first = store.read('codex_test');
  const second = store.read('codex_test');
  assert.equal(first, second);
  await first;
  await store.read('codex_test');
  assert.deepEqual(reads, [false]);
  await store.read('codex_test', true);
  await store.read('codex_test', true);
  assert.deepEqual(reads, [false, true]);
});

test('a stale read cannot replace an options receipt', async () => {
  let finish!: (value: ChatSettingsOptions) => void;
  const store = new ChatOptionStore(() => new Promise((resolve) => { finish = resolve; }));
  const pending = store.read('codex_test');
  await Promise.resolve();
  store.apply('codex_test', options('new'));
  finish(options('old'));
  await pending;
  assert.equal(store.get('codex_test')?.model, 'new');
});

test('a change the app tells of shows at once, and what goes with it is read again, once', async () => {
  let reads = 0;
  const store = new ChatOptionStore(async () => ({ ...options(reads++ ? 'other' : 'current'), effort: reads > 1 ? 'low' : 'high' }));
  const seen: (string | null | undefined)[] = [];
  store.subscribe('codex_test', () => seen.push(store.get('codex_test')?.model));
  await store.read('codex_test');
  store.patchExisting('codex_test', { model: 'other' });
  assert.deepEqual(seen, ['current', 'other']);
  await store.read('codex_test');
  assert.equal(store.get('codex_test')?.effort, 'low');
  store.patchExisting('codex_test', { model: 'other' });
  await store.read('codex_test');
  assert.equal(reads, 2);
});
