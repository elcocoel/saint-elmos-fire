// The iPhone's and iPad's own message box shows the permission's choices in its own menu (composer-voice's AppBox.tsx):
// the page's trigger says what they are, and sets the one that is picked there as if it was picked here.
import assert from 'node:assert/strict';
import test from 'node:test';

import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

import type { ChatSettingsOptions } from '@elmo/orca-client/chat-settings.ts';
import { ChatPermissionPicker, PERMISSION_CHOSEN } from '../src/orca/components/native-chat/ChatSettingsPicker.tsx';

const CHAT = {
  sessionId: 'a', agent: 'claude', model: 'opus', effort: 'high', fastMode: null, permissionMode: 'ask', reportedPermissionMode: null,
  permissionModes: ['ask', 'accept-edits', 'auto', 'full-access'], interactionMode: null, planSupported: false, models: [], context: null,
} as unknown as ChatSettingsOptions;

function draw(options: ChatSettingsOptions, pending: 'permissionMode' | null = null) {
  const node = new EventTarget(), sets: [string, unknown][] = [];
  let opened = 0, renderer!: TestRenderer.ReactTestRenderer;
  const at = (now: 'permissionMode' | null) => <ChatPermissionPicker options={options} pending={now} onSet={(key, value) => { sets.push([key, value]); }} onOpen={() => { opened++; }} />;
  act(() => { renderer = TestRenderer.create(at(pending), { createNodeMock: () => node }); });
  const trigger = renderer.root.findAll((n) => n.type === 'button' && String(n.props.className).includes('fm-permission-trigger'))[0];
  return { sets, opened: () => opened, choices: trigger && JSON.parse(trigger.props['data-choices']),
    say: (detail: string | null) => act(() => { node.dispatchEvent(new CustomEvent(PERMISSION_CHOSEN, { detail })); }) };
}

test('the trigger says Orca’s four in their order, by the names Fire has for them', () => {
  assert.deepEqual(draw(CHAT).choices, [
    { id: 'ask', name: 'Ask for approval', mode: 'ask', chosen: true, on: true },
    { id: 'accept-edits', name: 'Accept edits', mode: 'accept-edits', chosen: false, on: true },
    { id: 'auto', name: 'Approve for me', mode: 'auto', chosen: false, on: true },
    { id: 'full-access', name: 'Full access', mode: 'full-access', chosen: false, on: true },
  ]);
});

test('a pick there is set here; the one it is already, or one while another is being set, is not', () => {
  const chat = draw(CHAT);
  chat.say('full-access');
  chat.say('ask');
  assert.deepEqual(chat.sets, [['permissionMode', 'full-access']]);
  const busy = draw(CHAT, 'permissionMode');
  busy.say('auto');
  assert.deepEqual(busy.sets, []);
  assert.ok(busy.choices.every((one: { on: boolean }) => !one.on));
});

test('opened there, the choices are asked for again, as when they open here', () => {
  const chat = draw(CHAT);
  chat.say(null);
  assert.equal(chat.opened(), 1);
  assert.deepEqual(chat.sets, []);
});

test('another app’s own choices keep its words, and have none of Fire’s icons', () => {
  const chat = draw({ ...CHAT, permissionModes: [], permission: { title: 'Approvals', value: 'some', editable: true,
    choices: [{ value: 'some', label: 'On request' }, { value: 'never', label: 'Never' }] } } as unknown as ChatSettingsOptions);
  assert.deepEqual(chat.choices, [{ id: 'some', name: 'On request', mode: '', chosen: true, on: true }, { id: 'never', name: 'Never', mode: '', chosen: false, on: true }]);
  chat.say('never');
  assert.deepEqual(chat.sets, [['permissionMode', 'never']]);
});

test('a chat with nothing to choose has no trigger', () => {
  assert.equal(draw({ ...CHAT, permissionModes: [] }).choices, undefined);
});
