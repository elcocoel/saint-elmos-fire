// a spoken message Orca queued, then deleted from the queue with its card's trash, came back in a watched pane
// of its chat as "sending" for ever: the card hid the heard row in the pane that saw it, but the row stayed in the
// chat's heard rows, and a pane drawn afresh (another chat selected) had no memory of the card. The card is the words'
// only copy once it holds them: the row leaves the chat's heard rows.
import assert from 'node:assert/strict';
import test from 'node:test';

import React, { useCallback, useState } from 'react';
import TestRenderer, { act } from 'react-test-renderer';

import type { ChatQueue } from '@elmo/orca-client/companion-api.ts';
import type { Turn } from '@/lib/domain/types.ts';
import { useHeardRows } from '../src/heard-rows.ts';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const CHAT = 'claude_2da42bce_a95d_4a3b_a4b6_cdf3c0bff40e';
const WORDS = 'Why did they give him a sword?';
const row = { id: 'optimistic:voice-input:tv', speaker: 'operator', content: WORDS, createdAt: '2026-12-13T15:44:00.000Z',
  source: 'voice', complete: true, heard: { state: 'sent', queued: true, finishedAt: 0 } } as unknown as Turn;
const queue = (texts: string[]): ChatQueue => ({
  queuedMessages: texts.map((text, index) => ({ messageId: `q${index}`, position: index, state: 'waiting',
    body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text }] } })),
  queuePause: null, nextQueuedMessageId: null,
} as unknown as ChatQueue);

let drawn: Turn[] = [];
function Pane({ vm, chatQueue }: { vm: Parameters<typeof useHeardRows>[0]; chatQueue: ChatQueue }) {
  drawn = useHeardRows(vm, CHAT, [], [], new Map(), chatQueue);
  return null;
}
let store: Record<string, readonly Turn[]> = {};
function Host({ chatQueue, paneKey }: { chatQueue: ChatQueue; paneKey: string }) {
  const [rows, setRows] = useState<Record<string, readonly Turn[]>>({ [CHAT]: [row] });
  store = rows;
  const heardRowsFor = useCallback((sessionId: string) => rows[sessionId] ?? [], [rows]);
  const forgetHeard = useCallback((sessionId: string, ids: readonly string[]) =>
    setRows((prev) => ({ ...prev, [sessionId]: (prev[sessionId] ?? []).filter((r) => !ids.includes(r.id)) })), []);
  return <Pane key={paneKey} vm={{ heardRowsFor, forgetHeard }} chatQueue={chatQueue} />;
}

test('a heard row its queued card took is gone from the chat once the card is deleted, also in a pane drawn afresh', () => {
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => { renderer = TestRenderer.create(<Host chatQueue={queue([WORDS])} paneKey="a" />); });
  assert.deepEqual(drawn.map((r) => r.content), [], 'shown once: as the card');
  act(() => { renderer.update(<Host chatQueue={queue([])} paneKey="a" />); });
  assert.deepEqual(drawn.map((r) => r.content), [], 'the card deleted: nothing in this pane');
  // The pane drawn afresh (another chat selected, a layout change): it never saw the card.
  act(() => { renderer.update(<Host chatQueue={queue([])} paneKey="b" />); });
  assert.deepEqual(drawn.map((r) => r.content), [], 'no "sending" ghost');
  assert.deepEqual(store[CHAT], [], 'the chat\'s heard rows hold nothing of it');
  renderer.unmount();
});
