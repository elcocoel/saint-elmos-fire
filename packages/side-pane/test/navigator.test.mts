// Companion tests: the chat navigator's ported rail logic and its client.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assistantReplyProse,
  buildNativeChatRailItems,
  mergeNativeChatRailOutline,
  nativeChatRailReplyPreview,
  nativeChatRailTickCapacity,
  selectNativeChatRailTicks,
  NATIVE_CHAT_RAIL_ROOMY_TICKS,
  type NativeChatRailItem,
} from '../src/orca/components/native-chat/viewport/rail/native-chat-message-rail-items.ts';
import { findActiveNativeChatRailItem } from '../src/orca/components/native-chat/viewport/rail/native-chat-active-rail-item.ts';
import { spanRailTurns } from '../src/orca/components/native-chat/viewport/rail/use-native-chat-message-rail.ts';
import { fetchOlder, fetchOutline, mergeItems, olderOutline, oldestHeld } from '../src/chat-navigator.ts';
import type { ItemView } from '@elmo/orca-client/companion-api.ts';

const msg = (itemId: string, sequence: number, role: string, text: string, extra: Partial<ItemView> = {}): ItemView =>
  ({ itemId, sequence, kind: 'message', role, text, ...extra });

test('one rail item per user message, in journal order, with collapsed preview text', () => {
  const items = buildNativeChatRailItems([
    msg('a2', 4, 'assistant', 'answer'),
    msg('u2', 5, 'user', 'second   question\n here'),
    msg('u1', 1, 'user', 'first'),
    { itemId: 't', sequence: 2, kind: 'tool-call' },
  ]);
  assert.deepEqual(items.map((i) => [i.id, i.slotIndex, i.text, i.sequence]), [['u1', 0, 'first', 1], ['u2', 1, 'second question here', 5]]);
  const again = buildNativeChatRailItems([msg('u1', 1, 'user', 'first'), msg('u2', 5, 'user', 'second   question\n here')], items);
  assert.equal(again, items, 'an unchanged set keeps its identity (no re-render of the ticks)');
});

test("Orca's sampling keeps both ends and the lit tick, and fits the pane's height", () => {
  const items: NativeChatRailItem[] = Array.from({ length: 100 }, (_, i) => ({ id: `m${i}`, slotIndex: i, text: `${i}`, hasImages: false }));
  const ticks = selectNativeChatRailTicks({ items, keepIds: ['m37'], maxTicks: 20 });
  assert.equal(ticks.length, 20);
  assert.equal(ticks[0].id, 'm0');
  assert.equal(ticks.at(-1)!.id, 'm99');
  assert.ok(ticks.some((t) => t.id === 'm37'));
  assert.equal(nativeChatRailTickCapacity(200), NATIVE_CHAT_RAIL_ROOMY_TICKS);
  assert.equal(nativeChatRailTickCapacity(1000), 100);
});

test('outline entries older than the loaded window come first, as jump targets without a row', () => {
  const loaded = buildNativeChatRailItems([msg('u9', 90, 'user', 'recent')]);
  const merged = mergeNativeChatRailOutline([{ id: 'u1', text: 'old', hasImages: false, sequence: 3 }, { id: 'u9', text: 'recent', hasImages: false }], loaded);
  assert.deepEqual(merged.map((i) => [i.id, i.slotIndex]), [['u1', null], ['u9', 0]]);
});

test('the active tick is the last user message at or above the fold, the newest at the bottom', () => {
  const ticks = [{ id: 'u1', slotIndex: 0 }, { id: 'u2', slotIndex: 1 }, { id: 'u3', slotIndex: 2 }];
  const rows = [{ index: 0, start: 0, end: 100 }, { index: 1, start: 400, end: 500 }, { index: 2, start: 900, end: 1000 }];
  const at = (scrollTop: number) => findActiveNativeChatRailItem({
    slots: ticks.map(() => ({ turnKey: undefined })), ticks, virtualItems: rows, scrollTop, clientHeight: 300, scrollHeight: 1300, previousActiveId: null,
  });
  assert.equal(at(50), 'u1');
  assert.equal(at(450), 'u2');
  assert.equal(at(1000), 'u3'); // at the bottom
});

test('scrolling through a reply lights its turn, not the tick from before (rows span their whole turn)', () => {
  const ticks = [{ id: 'u1', slotIndex: 0 }, { id: 'u2', slotIndex: 1 }, { id: 'u3', slotIndex: 2 }];
  const bubbles = [{ index: 0, start: 0, end: 100 }, { index: 1, start: 400, end: 500 }, { index: 2, start: 900, end: 1000 }];
  const at = (scrollTop: number, previousActiveId: string | null) => findActiveNativeChatRailItem({
    slots: ticks.map(() => ({ turnKey: undefined })), ticks, virtualItems: spanRailTurns(bubbles, 2000),
    scrollTop, clientHeight: 300, scrollHeight: 2000, previousActiveId,
  });
  assert.equal(at(250, 'u3'), 'u1'); // inside u1's reply
  assert.equal(at(700, 'u1'), 'u2'); // inside u2's reply
  assert.equal(at(1200, 'u1'), 'u3'); // inside the last reply, not at the bottom
});

test("the preview's reply: the turn's last assistant prose, Orca's way (no code, no markers, 200 characters)", () => {
  const loaded = [
    msg('u1', 1, 'user', 'q', { turnItemId: 't1' }),
    msg('a1', 2, 'assistant', 'thinking out loud', { turnItemId: 't1' }),
    msg('a2', 3, 'assistant', '## Done\n```js\nconst x = 1\n```\n- **All** tests pass', { turnItemId: 't1' }),
    msg('u2', 4, 'user', 'next', { turnItemId: 't2' }),
  ];
  const items = buildNativeChatRailItems(loaded);
  assert.equal(nativeChatRailReplyPreview(loaded, items, 'u1'), 'Done All tests pass');
  assert.equal(nativeChatRailReplyPreview(loaded, [{ id: 'old', slotIndex: null, text: '', hasImages: false, reply: 'from the outline' }], 'old'), 'from the outline');
  assert.equal(assistantReplyProse('x'.repeat(500)).length, 200);
});

test('the pane merges older pages in front; the outline offers only what it does not hold', () => {
  const loaded = [msg('u5', 50, 'user', 'live'), msg('a5', 51, 'assistant', 'reply')];
  const older = [msg('u1', 10, 'user', 'old'), msg('u5', 50, 'user', 'stale copy')];
  const merged = mergeItems(older, loaded);
  assert.deepEqual(merged.map((i) => i.itemId), ['u1', 'u5', 'a5']);
  assert.equal(merged[1].text, 'live');
  assert.equal(oldestHeld(merged), 10);
  assert.equal(oldestHeld([]), null);
  const outline = olderOutline([
    { itemId: 'u0', sequence: 3, preview: 'very  old', imageCount: 1, reply: 'r' },
    { itemId: 'u1', sequence: 10, preview: 'old', imageCount: 0 },
  ], 10);
  assert.deepEqual(outline, [{ id: 'u0', text: 'very old', hasImages: true, reply: 'r', turnKey: undefined, sequence: 3 }]);
});

test('the client reads the outline and pages before a sequence', async () => {
  const urls: string[] = [];
  const fake = async (url: string) => {
    urls.push(url);
    return url.includes('/outline')
      ? new Response(JSON.stringify({ entries: [{ itemId: 'u1', sequence: 3, preview: 'hi', imageCount: 0 }] }))
      : new Response(JSON.stringify({ items: [msg('u1', 3, 'user', 'hi')], hasOlder: false, oldestSequence: 3 }));
  };
  assert.equal((await fetchOutline('opencode_x', fake))[0].itemId, 'u1');
  const page = await fetchOlder('opencode_x', 40, 200, fake);
  assert.equal(page.hasOlder, false);
  assert.equal(urls[1], '/api/chats/opencode_x/history?before=40&limit=200');
  await assert.rejects(fetchOutline('real', async () => new Response(JSON.stringify({ error: 'outside' }), { status: 403 })), /outside/);
});
