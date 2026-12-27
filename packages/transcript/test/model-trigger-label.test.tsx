// Fire's model trigger names the model by Orca's label, in Fire's capitals, with the raw id in
// the hover title. Before, it showed the raw id (e.g. OMLX/PECULIAR-RAGDOLL--CYBER-TIEL-CODER-35B-A3B-MLX-OQ6E-MTP).
import assert from 'node:assert/strict';
import test from 'node:test';

import type { ChatSettingsOptions } from '@elmo/orca-client/chat-settings';
import { modelTriggerFacts, modelTriggerLabel } from '../src/orca/components/native-chat/ChatSettingsPicker.tsx';

const base: ChatSettingsOptions = {
  sessionId: 'claude_test', agent: 'claude', model: 'claude-opus-5-5', effort: 'xhigh', fastMode: false,
  permissionMode: 'full-access', reportedPermissionMode: null, permissionModes: ['ask', 'full-access'],
  interactionMode: 'default', planSupported: true,
  models: [
    { id: 'claude-opus-5-5', label: 'Claude Opus 5.5', isDefault: false, efforts: ['high', 'xhigh'] },
    { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5', isDefault: true, efforts: [] },
  ],
  context: null,
};

test("the trigger shows Orca's label for the current model, not its id", () => {
  assert.equal(modelTriggerLabel(base), 'Claude Opus 5.5');
  const local: ChatSettingsOptions = {
    ...base, agent: 'opencode', model: 'omlx/peculiar-ragdoll--Cyber-Tiel-Coder-35B-A3B-MLX-oQ6e-MTP',
    models: [{ id: 'omlx/peculiar-ragdoll--Cyber-Tiel-Coder-35B-A3B-MLX-oQ6e-MTP', label: 'omlx/Cyber-Tiel-Coder-35B-A3B-MLX-oQ6e-MTP', isDefault: true, efforts: [] }],
  };
  assert.equal(modelTriggerLabel(local), 'omlx/Cyber-Tiel-Coder-35B-A3B-MLX-oQ6e-MTP');
});

test('without a label (or a model Orca did not list) the id is shown, as before; no model, nothing', () => {
  assert.equal(modelTriggerLabel({ ...base, models: [] }), 'claude-opus-5-5');
  assert.equal(modelTriggerLabel({ ...base, models: [{ id: 'claude-opus-5-5', label: '  ', isDefault: false, efforts: [] }] }), 'claude-opus-5-5');
  assert.equal(modelTriggerLabel({ ...base, model: null }), null);
});

test('a default effort is not said beside a model whose name already says default', () => {
  const claude = { ...base, model: 'default', effort: 'default', models: [{ id: 'default', label: 'Default (recommended)', isDefault: true, efforts: ['default', 'high'] }] };
  assert.deepEqual([modelTriggerLabel(claude), ...modelTriggerFacts(claude)], ['Default (recommended)']);
  assert.deepEqual(modelTriggerFacts({ ...claude, effort: 'high', fastMode: true }), ['high', 'fast']);
  assert.deepEqual(modelTriggerFacts({ ...base, effort: 'default' }), ['default']);
});
