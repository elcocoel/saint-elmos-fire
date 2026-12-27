import assert from 'node:assert/strict';
import test from 'node:test';
import * as picker from '../src/orca/components/native-chat/ChatSettingsPicker.tsx';

test('model shorthand drops the app name or the common model prefix, never the entire name', () => {
  assert.equal(typeof picker.modelShorthand, 'function');
  const short = picker.modelShorthand;
  assert.equal(short('Claude Opus 5.5', 'Claude Code', ['Claude Opus 5.5', 'Fable 5.2']), 'Opus 5.5');
  assert.equal(short('GPT-6.1-Sol', 'Codex', ['GPT-6.1-Sol', 'GPT-5.6-Luna']), '6.1-Sol');
  assert.equal(short('Fable 5.2', 'Claude Code', ['Claude Opus 5.5', 'Fable 5.2']), 'Fable 5.2');
  assert.equal(short('omlx/model', 'Codex', ['omlx/model']), 'omlx/model');
  assert.equal(short('Claude', 'Claude Code', ['Claude']), 'Claude');
  assert.equal(short('made-up', 'Goose', ['made-up']), 'made-up');
});
