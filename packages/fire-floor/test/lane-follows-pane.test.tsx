// The lane follows the focused pane's chat, also when Fire starts before the chat's app has connected: a pane whose chat
// the engine refused then had no message box (lane-follows-pane.ts).
import assert from 'node:assert/strict';
import test from 'node:test';

import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { useLaneFollowsPane } from '../src/lane-follows-pane.ts';

const CHAT = 'claude-code~me-1';

/** The window around the hook: an engine that knows the chats in `knows`, and a lane that moves when it says yes. */
async function floor(knows: Set<string>, first: { connected: string | null; listed: boolean; ready?: boolean }) {
  const asked: string[] = [];
  let lane: string | null = null;
  function Window({ connected, listed, ready = true }: typeof first) {
    const [on, setOn] = React.useState<string | null>(null);
    lane = on;
    useLaneFollowsPane({ connected, lane: on, listed, ready, select: async (id) => {
      asked.push(id);
      await Promise.resolve();
      if (knows.has(id)) setOn(id);
    } });
    return null;
  }
  let renderer!: TestRenderer.ReactTestRenderer;
  await act(async () => { renderer = TestRenderer.create(<Window {...first} />); });
  return {
    asked, lane: () => lane,
    show: (next: typeof first) => act(async () => { renderer.update(<Window {...next} />); }),
    close: () => act(() => renderer.unmount()),
  };
}

test('a chat open when Fire stopped is asked for again when its app has connected', async () => {
  const knows = new Set<string>();
  const window = await floor(knows, { connected: CHAT, listed: false });
  assert.deepEqual([window.asked, window.lane()], [[CHAT], null]);
  knows.add(CHAT);
  await window.show({ connected: CHAT, listed: true });
  assert.deepEqual([window.asked, window.lane()], [[CHAT, CHAT], CHAT]);
  window.close();
});

test('a chat the engine took is asked for once, listed before or after', async () => {
  for (const listed of [true, false]) {
    const window = await floor(new Set([CHAT]), { connected: CHAT, listed });
    await window.show({ connected: CHAT, listed: true });
    assert.deepEqual([window.asked, window.lane()], [[CHAT], CHAT]);
    window.close();
  }
});

test('a listed chat the engine keeps refusing is not asked for over and over', async () => {
  const window = await floor(new Set(), { connected: CHAT, listed: true });
  for (let turn = 0; turn < 5; turn += 1) await window.show({ connected: CHAT, listed: true });
  assert.deepEqual(window.asked, [CHAT, CHAT]);
  window.close();
});

test('nothing is asked before the engine can answer, and another pane\'s chat is asked for at once', async () => {
  const window = await floor(new Set([CHAT, 'b']), { connected: CHAT, listed: true, ready: false });
  assert.deepEqual(window.asked, []);
  await window.show({ connected: CHAT, listed: true });
  await window.show({ connected: 'b', listed: false });
  assert.deepEqual([window.asked, window.lane()], [[CHAT, 'b'], 'b']);
  window.close();
});
