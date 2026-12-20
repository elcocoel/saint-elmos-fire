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

test('pins: one per model plus one for the effort; the default is marked; a press pins, a pinned one does nothing', () => {
  const sets: [string, string][] = [];
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => {
    renderer = TestRenderer.create(<ModelPanel options={CLAUDE_CODE} pending={null} onSet={(k, v) => sets.push([k, v])} onClose={() => {}} />);
  });
  const found = pins(renderer.root);
  assert.equal(found.length, 3);
  // The effort's pin sits beside the effort, on the current model's row, before that row's own pin.
  assert.deepEqual(found.map((p) => p.props['aria-label']), ['Default (recommended): the default for new chats',
    'Make High effort the default for new chats', 'Make Opus the default for new chats']);
  assert.deepEqual(found.map((p) => p.props['aria-pressed']), [true, false, false]);
  const row = renderer.root.find((n) => n.props.className === 'fm-model-row' && n.props['data-current'] === 'true');
  assert.equal(row.findAll((n) => n.type === 'button' && n.props.className === 'fm-model-pin').length, 2);
  act(() => found[0]!.props.onClick());
  act(() => found[2]!.props.onClick());
  act(() => found[1]!.props.onClick());
  assert.deepEqual(sets, [['default:model', 'opus'], ['default:effort', 'high']]);
});

test('pins: a pinned effort shows pressed; no pins for a chat whose default Fire does not hold (Orca)', () => {
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => {
    renderer = TestRenderer.create(
      <ModelPanel options={{ ...CLAUDE_CODE, pinned: { effort: 'high' } }} pending={null} onSet={() => {}} onClose={() => {}} />,
    );
  });
  assert.equal(pins(renderer.root)[1]!.props['aria-pressed'], true);
  act(() => {
    renderer.update(<ModelPanel options={{ ...CLAUDE_CODE, pinsDefault: false }} pending={null} onSet={() => {}} onClose={() => {}} />);
  });
  assert.equal(pins(renderer.root).length, 0);
});
