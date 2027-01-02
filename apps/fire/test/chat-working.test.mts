// Is a chat at work, for its tab and its pane? The voice's chat follows the lane's own
// fact (what Fire's black "Working" row showed), every other chat its listed state; a chat that needs the user says that.
import assert from 'node:assert/strict';
import test from 'node:test';

import type { PlacedChat } from '@elmo/orca-client/orca-tree';
import { chatWorking, laneWorking, marksChat } from '@elmo/composer-voice/chat-working';

const chat = (state: PlacedChat['state'], outcome: string | null = null) => ({ sessionId: 'c1', state, outcome }) as unknown as PlacedChat;

test('a chat the lane does not hold: its listed state', () => {
  assert.equal(chatWorking(chat('working'), null), true);
  assert.equal(chatWorking(chat('idle'), null), false);
  assert.equal(chatWorking(chat('done', 'failure'), null), false);
  assert.equal(chatWorking(undefined, null), false);
});

test("the lane's chat: the lane's own fact, at once, whatever the list still says", () => {
  assert.equal(chatWorking(chat('idle'), true), true, 'a turn just started, the list a beat behind');
  assert.equal(chatWorking(chat('working'), false), false, 'a turn just ended, the list a beat behind');
  assert.equal(chatWorking(chat('done', 'failure'), true), true);
});

test("the lane's own fact is for the chat it holds, whichever app's it is", () => {
  const lane = { selectedView: {}, selectedOrcaChatId: 'codex~c1', liveState: 'started', voiceWorking: false };
  assert.equal(laneWorking(lane, 'codex~c1'), true);
  assert.equal(laneWorking({ ...lane, liveState: null }, 'codex~c1'), false);
  assert.equal(laneWorking({ ...lane, liveState: null, voiceWorking: true }, 'codex~c1'), true);
  assert.equal(laneWorking(lane, 'c2'), null);
  assert.equal(laneWorking(lane, null), null);
  assert.equal(laneWorking({ ...lane, selectedView: undefined }, 'codex~c1'), null);
});

test('a chat that needs the user says that, never "working"', () => {
  for (const state of ['blocked', 'waiting'] as const) {
    assert.equal(chatWorking(chat(state), null), false);
    assert.equal(chatWorking(chat(state), true), false);
  }
});

test("the tab's marks follow the same fact; a chat that needs the user keeps its own state", () => {
  const listed = chat('working');
  assert.equal(marksChat(listed, true), listed, 'already in line: the same object');
  assert.equal(marksChat(chat('working'), false).state, 'idle');
  assert.equal(marksChat(chat('idle'), true).state, 'working');
  assert.equal(marksChat(chat('done', 'failure'), true).state, 'working');
  assert.equal(marksChat(chat('blocked'), true).state, 'blocked');
  assert.equal(marksChat(chat('waiting'), false).state, 'waiting');
});
