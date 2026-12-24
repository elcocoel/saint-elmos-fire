// Maps and lists of objects (src/settings-values.ts, SettingsObject.tsx): named rows with a detail page, never a JSON wall; secrets masked.
import assert from 'node:assert/strict';
import test from 'node:test';
import { at, columns, entries, isNested, MASK, summary } from '../src/settings-values.ts';

const aliases = { base: { modelConfig: { generateContentConfig: { temperature: 0 } } }, 'chat-base': { extends: 'base', modelConfig: {} } };
const hooks = [{ matcher: 'write_file|replace', hooks: [{ type: 'command', command: './check.sh' }] }, { hooks: [] }];

test('a map is its names; a list of objects is named by each item’s own name, else its place', () => {
  assert.equal(summary(aliases), 'base, chat-base');
  assert.deepEqual(entries(hooks).map(([name]) => name), ['write_file|replace', '2']);
  // A hook group with no matcher is named by the command it runs.
  assert.deepEqual(entries([{ hooks: [{ type: 'command', command: 'node ~/.gemini/hooks/guard.js' }] }]).map(([name]) => name),
    ['node ~/.gemini/hooks/guard.js']);
  assert.deepEqual(entries([{ provider: 'openai-codex', model: 'gpt-5.5' }]).map(([name]) => name), ['gpt-5.5']);
  assert.ok(isNested(aliases) && isNested(hooks) && !isNested(['a', 'b']) && !isNested('x'));
});

test('a path opens the entry it names, at any depth', () => {
  assert.deepEqual(at(aliases, ['base', 'modelConfig']), { generateContentConfig: { temperature: 0 } });
  assert.equal(at(hooks, ['write_file|replace', 'hooks', './check.sh', 'type']), 'command');
  assert.equal(at(aliases, ['missing']), undefined);
});

test('values as the app means them: On/Off, never raw true/false/null; secrets masked', () => {
  assert.equal(summary(true), 'On');
  assert.equal(summary(null), '—');
  assert.equal(summary(['a', 'b']), 'a, b');
  assert.equal(summary('sk-live-123', 'apiKey'), MASK);
  assert.equal(summary('abc', 'GITHUB_TOKEN'), MASK);
  assert.equal(summary('value', 'DEBUG', 'env'), MASK);
  assert.equal(summary('Bearer x', 'Authorization', 'headers'), MASK);
  assert.equal(summary('gpt-5.5', 'model'), 'gpt-5.5');
});

test('a record shows its values, never its field names; a list of records gets its keys as column headings', () => {
  const references = [{ provider: 'openai-codex', model: 'gpt-5.5' }, { provider: 'openrouter', model: 'deepseek/deepseek-v4-pro' }];
  assert.equal(summary(references[0]), 'openai-codex · gpt-5.5');
  assert.equal(summary(references), 'gpt-5.5, deepseek/deepseek-v4-pro');
  assert.deepEqual(columns(references), ['provider', 'model']);
  // An entry with a plain value beside deeper ones (an alias that extends another) shows that value.
  assert.equal(summary(aliases['chat-base']), 'base');
  assert.equal(columns(aliases), undefined);
  assert.equal(summary({ command: 'npx', env: { API_KEY: 'x' } }), 'npx');
});
