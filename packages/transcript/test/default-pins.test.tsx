// Defaults per app: the model menu's "make default" pins, for another app's chat whose
// default Fire holds. Orca's own chats get no pins (Orca's settings hold their default).
import assert from 'node:assert/strict';
import test from 'node:test';

import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

import type { ChatSettingsOptions } from '@elmo/orca-client/chat-settings.ts';
import { ModelPanel } from '../src/orca/components/native-chat/ChatSettingsPicker.tsx';

const CLAUDE_CODE: ChatSettingsOptions = {
  sessionId: 'claude-code~abc',
  agent: 'claude-code',
  model: 'opus',
  effort: 'high',
  fastMode: null,
  permissionMode: 'default',
  reportedPermissionMode: null,
  permissionModes: [],
  interactionMode: null,
  planSupported: false,
  models: [
    { id: 'default', label: 'Default (recommended)', isDefault: true, efforts: ['default', 'low', 'high'],
      effortOptions: [{ value: 'default', label: 'Default' }, { value: 'low', label: 'Low' }, { value: 'high', label: 'High' }],
      defaultEffort: 'default' },
    { id: 'opus', label: 'Opus', isDefault: false, efforts: ['default', 'low', 'high'],
      effortOptions: [{ value: 'default', label: 'Default' }, { value: 'low', label: 'Low' }, { value: 'high', label: 'High' }],
      defaultEffort: 'default' },
  ],
  context: null,
  pinsDefault: true,
  pinned: {},
};

function pins(root: TestRenderer.ReactTestInstance) {
  return root.findAll((n) => n.type === 'button' && n.props.className === 'fm-model-pin');
}

test('pins: one per model, never two in a row; the current one keeps its effort too', async () => {
  const sets: [string, string][] = [];
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => {
    renderer = TestRenderer.create(<ModelPanel options={CLAUDE_CODE} pending={null} onSet={(k, v) => { sets.push([k, v]); }} onClose={() => {}} />);
  });
  const found = pins(renderer.root);
  assert.deepEqual(found.map((p) => p.props['aria-label']), ['Default (recommended): the default for new chats',
    'Make Opus, High effort the default for new chats']);
  assert.deepEqual(found.map((p) => p.props['aria-pressed']), [true, false]);
  await act(async () => found[0]!.props.onClick());
  await act(async () => found[1]!.props.onClick());
  assert.deepEqual(sets, [['default:model', 'opus'], ['default:effort', 'high']]);
});

test('pins: the current model is the default only with its effort; no pins for a chat whose default Fire does not hold (Orca)', async () => {
  const sets: [string, string][] = [];
  const show = (more: Partial<ChatSettingsOptions>) => (
    <ModelPanel options={{ ...CLAUDE_CODE, models: CLAUDE_CODE.models.map((m) => ({ ...m, isDefault: m.id === 'opus' })), ...more }}
      pending={null} onSet={(k, v) => { sets.push([k, v]); }} onClose={() => {}} />);
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => { renderer = TestRenderer.create(show({ pinned: { model: 'opus', effort: 'high' } })); });
  assert.equal(pins(renderer.root)[1]!.props['aria-pressed'], true);
  act(() => renderer.update(show({ pinned: { model: 'opus' } })));
  assert.equal(pins(renderer.root)[1]!.props['aria-pressed'], false);
  await act(async () => pins(renderer.root)[1]!.props.onClick());
  assert.deepEqual(sets, [['default:effort', 'high']]);
  act(() => renderer.update(show({ pinsDefault: false })));
  assert.equal(pins(renderer.root).length, 0);
});
