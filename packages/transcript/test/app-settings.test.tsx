// A chat's own settings, for another app's chats (Codex and Claude Code chats came without the
// permission chip). Orca's chip, as it is, drawn from the app's own choices and words; every other setting the app
// reports on the current model's row in the model popover, like Effort (ChatSettingsPicker.tsx; the engine's options
// `permission` and `settings`, homes/chat.py).
import assert from 'node:assert/strict';
import test from 'node:test';

import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

import { type ChatSettingsOptions } from '@elmo/orca-client/chat-settings.ts';
import {
  AppPermissionList,
  appPermissionLabel,
  ModelPanel,
} from '../src/orca/components/native-chat/ChatSettingsPicker.tsx';

const CLAUDE_CODE: ChatSettingsOptions = {
  sessionId: 'claude-code~talk',
  agent: 'claude',
  model: 'default',
  effort: 'high',
  fastMode: null,
  permissionMode: 'acceptEdits',
  reportedPermissionMode: null,
  permissionModes: [],
  interactionMode: null,
  planSupported: false,
  models: [{ id: 'default', label: 'Default (recommended)', isDefault: true, efforts: ['low', 'high'],
    effortOptions: [{ value: 'low', label: 'Low' }, { value: 'high', label: 'High' }] }],
  context: null,
  permission: { key: 'permissions', title: 'Permissions', value: 'acceptEdits', editable: true, choices: [
    { value: 'ask', label: 'Ask before every command' }, { value: 'default', label: 'Ask permissions' },
    { value: 'acceptEdits', label: 'Accept edits' }, { value: 'plan', label: 'Plan mode' }] },
  settings: [],
};

const CODEX: ChatSettingsOptions = {
  ...CLAUDE_CODE,
  sessionId: 'codex~codex-talk',
  agent: 'codex',
  permission: { key: 'permissions', title: 'Permissions', value: 'untrusted', editable: true, choices: [
    { value: 'untrusted', label: 'Ask for untrusted commands' }, { value: 'never', label: 'Never approve' }] },
  settings: [
    { key: 'mode', title: 'Mode', value: 'default', editable: true,
      choices: [{ value: 'default', label: 'default' }, { value: 'plan', label: 'plan' }] },
    { key: 'speed', title: 'Speed', value: 'standard', editable: false,
      choices: [{ value: 'standard', label: 'standard' }, { value: 'fast', label: 'fast' }] },
  ],
};

function texts(node: TestRenderer.ReactTestInstance): string {
  return node.findAll((n) => typeof n.type === 'string').map((n) => n.children.filter((c) => typeof c === 'string').join('')).join(' ');
}

test("the chip names the app's current permission in its own words", () => {
  assert.equal(appPermissionLabel(CLAUDE_CODE), 'Accept edits');
  assert.equal(appPermissionLabel(CODEX), 'Ask for untrusted commands');
  assert.equal(appPermissionLabel({ ...CODEX, permission: { ...CODEX.permission!, value: 'later' } }), 'later',
    'a value the app has no label for: the value');
  assert.equal(appPermissionLabel({ ...CODEX, permission: null }), null, "Orca's chats: Orca's own chip");
});

test("the chip's list is the app's choices, the current marked; a pick reports the app's value", () => {
  const picked: string[] = [];
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => {
    renderer = TestRenderer.create(
      <AppPermissionList setting={CLAUDE_CODE.permission!} disabled={false} onSelect={(value) => picked.push(value)} />,
    );
  });
  const rows = renderer.root.findAll((n) => n.type === 'button' && n.props.role === 'radio');
  assert.deepEqual(rows.map((r) => r.props['data-mode']), ['ask', 'default', 'acceptEdits', 'plan']);
  assert.deepEqual(rows.map((r) => r.props['aria-checked']), [false, false, true, false]);
  assert.match(texts(renderer.root), /Ask before every command.*Ask permissions.*Accept edits.*Plan mode/);
  assert.deepEqual(rows.map((r) => r.findAll((n) => n.type === 'svg').length), [0, 0, 1, 0], 'the mark is on the current row');
  assert.equal(renderer.root.findAll((n) => n.props.className === 'fm-menu-radio-indicator').length, 0, 'and never over its first letters');
  act(() => rows[3]!.props.onClick());
  assert.deepEqual(picked, ['plan']);
});

test("a chat whose app won't take changes here shows its permission, and nothing can be picked", () => {
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => {
    renderer = TestRenderer.create(
      <AppPermissionList setting={{ ...CODEX.permission!, editable: false }} disabled={false} onSelect={() => {}} />,
    );
  });
  const rows = renderer.root.findAll((n) => n.type === 'button' && n.props.role === 'radio');
  assert.ok(rows.length === 2 && rows.every((r) => r.props.disabled === true));
});

test("every other setting the app reports is on the current model's row in the model popover, written back by its own key", () => {
  const set: [string, string][] = [];
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => {
    renderer = TestRenderer.create(<ModelPanel options={CODEX} pending={null} onSet={(k, v) => set.push([k, v])} onClose={() => {}} />);
  });
  const row = renderer.root.find((n) => n.props.className === 'fm-model-row' && n.props['data-current'] === 'true');
  const mode = row.findByProps({ 'aria-label': 'Mode' });
  const speed = row.findByProps({ 'aria-label': 'Speed' });
  assert.deepEqual(mode.findAllByType('option').map((o) => texts(o)), ['default', 'plan']);
  assert.equal(mode.props.value, 'default');
  act(() => mode.props.onChange({ target: { value: 'plan' } }));
  assert.deepEqual(set, [['mode', 'plan']]);
  assert.equal(speed.props.disabled, true, 'not changeable here');
  assert.equal(speed.props.value, 'standard', 'shown, not picked');
  act(() => mode.props.onChange({ target: { value: 'default' } }));
  assert.deepEqual(set, [['mode', 'plan']], 'the current value writes nothing (Orca)');
});

test("a chat whose model isn't in its list keeps its settings in a row under the list", () => {
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => {
    renderer = TestRenderer.create(<ModelPanel options={{ ...CODEX, model: 'gone' }} pending={null} onSet={() => {}} onClose={() => {}} />);
  });
  assert.equal(renderer.root.findAll((n) => n.props.className === 'fm-model-row' && n.props['data-current'] === 'true').length, 0);
  const rows = renderer.root.find((n) => n.props.className === 'fm-option-rows');
  assert.ok(rows.findByProps({ 'aria-label': 'Mode' }) && rows.findByProps({ 'aria-label': 'Speed' }));
});
