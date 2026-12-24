// The lane follows the focused pane's chat, also when Fire starts before the chat's app has connected: a pane whose chat
// the engine refused then had no message box (lane-follows-pane.ts).
import assert from 'node:assert/strict';
import test from 'node:test';

import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { useLaneFollowsPane } from '../src/lane-follows-pane.ts';

const CHAT = 'claude-code~me-1';

/** The window around the hook: an engine that knows the chats in `knows`, and a lane that moves when it says yes. */
async function floor(knows: Set<string>, first: { connected: string | null; listed: boolean; ready?: boolean; app?: boolean; startedAgain?: number }) {
  const asked: string[] = [];
  let lane: string | null = null;
  let letGo = () => {};
  function Window({ connected, listed, ready = true, app = true, startedAgain = 0 }: typeof first) {
    const [on, setOn] = React.useState<string | null>(null);
    lane = on;
    letGo = () => setOn(null);
    useLaneFollowsPane({ connected, lane: on, listed, ready, app, startedAgain, select: async (id) => {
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
    /** The engine is gone and back: it has no chat picked, and the page hears so. */
    engineBack: (next: typeof first) => act(async () => { renderer.update(<Window {...next} />); await Promise.resolve(); letGo(); }),
    /** The page let the chat go itself (a hidden chat). */
    letGo: () => act(async () => letGo()),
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

test('an engine that starts again is asked for the chat on screen, once each time', async () => {
  const window = await floor(new Set([CHAT]), { connected: CHAT, listed: true });
  for (let start = 1; start <= 3; start += 1) {
    await window.engineBack({ connected: CHAT, listed: true, startedAgain: start });
    assert.deepEqual([window.asked.length, window.lane()], [1 + start, CHAT]);
  }
  window.close();
});

test('after such a start a chat waits for its app, and a line that comes back with it asks once', async () => {
  const window = await floor(new Set([CHAT]), { connected: CHAT, listed: true });
  await window.engineBack({ connected: CHAT, listed: true, ready: false, app: false, startedAgain: 1 });
  await window.show({ connected: CHAT, listed: true, ready: false, app: false, startedAgain: 1 });
  assert.equal(window.asked.length, 1);
  await window.show({ connected: CHAT, listed: true, ready: true, app: true, startedAgain: 1 });
  assert.deepEqual([window.asked.length, window.lane()], [2, CHAT]);
  window.close();
});

test('a chat the page let go of stays let go', async () => {
  const window = await floor(new Set([CHAT]), { connected: CHAT, listed: true });
  await window.letGo();
  assert.deepEqual([window.asked, window.lane()], [[CHAT], null]);
  window.close();
});
