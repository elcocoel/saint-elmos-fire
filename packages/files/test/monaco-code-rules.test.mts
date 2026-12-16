// The file viewer draws code in the theme's code colours: every token Monaco's own light and dark themes colour has a rule
// of ours, so none of Monaco's colours shows through (its themes are inherited for the rest of the editor).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { codeRules } from '../src/orca/lib/monaco-code-rules.ts';

test("every token Monaco colours takes one of the theme's colours", () => {
  const source = readFileSync('node_modules/monaco-editor/esm/vs/editor/standalone/common/themes.js', 'utf8');
  const own = source.slice(0, source.indexOf('const hc_black'));
  const stock = [...own.matchAll(/token: '([^']+)', foreground/g)].map((match) => match[1]!);
  assert.ok(stock.length > 60, `${stock.length} stock rules read`);
  const ours = new Map(codeRules((role) => role).map((rule) => [rule.token, rule.foreground]));
  assert.deepEqual(stock.filter((token) => !ours.has(token)), []);
  assert.equal(ours.get('string.key.json'), '--code-property');
});

test('a role the page does not have leaves its tokens alone', () => {
  assert.deepEqual(codeRules(() => null), []);
});
