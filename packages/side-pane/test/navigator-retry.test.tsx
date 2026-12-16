// A failed older page, Orca's way (use-native-chat-older-history-autoload.ts @ ccd4592: a failure stops
// auto-loading and offers "Load earlier messages", whose click retries). Fire's navigator used to mark the history
// exhausted on any error, so the transcript's top went quiet with older history still there. Now a failure keeps the
// history pageable, and the rail's jump (loadUntil) gives up after the failed page instead of asking again and again.
import assert from 'node:assert/strict';
import test from 'node:test';

import { register } from 'node:module';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

import type { ItemView } from '@elmo/orca-client/companion-api.ts';
import type { ChatNavigator } from '../src/ChatNavigator.tsx';

// The navigator's module imports the rail's stylesheet; ESM has no CSS, so it loads as an empty module here.
register(
  'data:text/javascript,' +
    encodeURIComponent(
      "export async function load(url, context, next) { return url.endsWith('.css') ? { format: 'module', source: 'export default {};', shortCircuit: true } : next(url, context); }",
    ),
);
const { useChatNavigator } = await import('../src/ChatNavigator.tsx');
// The rail's jump waits a tick with window.setTimeout.
(globalThis as { window?: unknown }).window ??= globalThis;

const SID = 'codex_test';
const loaded: ItemView[] = [
  { itemId: 'u9', sequence: 90, kind: 'message', role: 'user', text: 'newest question', turnItemId: null },
  { itemId: 'a9', sequence: 91, kind: 'message', role: 'assistant', text: 'newest answer', turnItemId: null },
];

type Answer = { status: number; body: unknown };
function stubFetch(history: Answer[]) {
  const calls: string[] = [];
  const was = globalThis.fetch;
  globalThis.fetch = (async (input: string) => {
    calls.push(String(input));
    const answer: Answer = String(input).includes('/outline')
      ? { status: 200, body: { entries: [{ itemId: 'u1', sequence: 1, preview: 'first question', imageCount: 0 }, { itemId: 'u9', sequence: 90, preview: 'newest question', imageCount: 0 }] } }
      : history.shift() ?? { status: 500, body: { error: 'no more answers' } };
    return new Response(JSON.stringify(answer.body), { status: answer.status, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  return { calls, restore: () => { globalThis.fetch = was; } };
}

function mount() {
  const box: { nav: ChatNavigator | null } = { nav: null };
  function Probe() {
    box.nav = useChatNavigator(SID, loaded);
    return null;
  }
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => { renderer = TestRenderer.create(<Probe />); });
  return { box, unmount: () => act(() => renderer.unmount()) };
}

const settle = () => act(async () => { for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setTimeout(resolve, 0)); });

test('a failed older page leaves "Load earlier" on offer, and the retry brings the page', async () => {
  const older = { status: 200, body: { items: [{ itemId: 'u1', sequence: 1, kind: 'message', role: 'user', text: 'first question', turnItemId: null }], hasOlder: false, oldestSequence: 1 } };
  const fetches = stubFetch([{ status: 500, body: { error: 'Orca is unreachable' } }, older]);
  try {
    const { box, unmount } = mount();
    await settle();
    assert.ok(box.nav?.loadEarlier, 'older history is on offer');
    act(() => box.nav!.loadEarlier!.load());
    await settle();
    assert.ok(box.nav?.loadEarlier, 'still on offer after the failure');
    assert.equal(box.nav!.loadEarlier!.loading, false);
    assert.deepEqual(box.nav!.items.map((item) => item.itemId), ['u9', 'a9']);
    act(() => box.nav!.loadEarlier!.load());
    await settle();
    assert.deepEqual(box.nav!.items.map((item) => item.itemId), ['u1', 'u9', 'a9'], 'the retry landed');
    assert.equal(box.nav!.loadEarlier, null, 'and the history is now whole');
    unmount();
  } finally {
    fetches.restore();
  }
});

// A guard for the change (today's code stops too, by calling the history exhausted).
test('the rail jump stops after a failed page (one request, not two hundred)', async () => {
  const fetches = stubFetch([]);
  try {
    const { box, unmount } = mount();
    await settle();
    let reached: boolean | null = null;
    await act(async () => { reached = await box.nav!.loadUntil(1); });
    assert.equal(reached, false);
    assert.equal(fetches.calls.filter((url) => url.includes('/history')).length, 1);
    unmount();
  } finally {
    fetches.restore();
  }
});
