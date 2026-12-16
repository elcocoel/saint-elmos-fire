import assert from 'node:assert/strict';
import test from 'node:test';
import { CHAT_DEFAULTS, DEFAULTS, normalizeAppearance } from '@elmo/fire-floor/appearance/preferences.ts';

test('older, damaged and out-of-range preferences resolve to supported Fire values', () => {
  for (const raw of [undefined, [], 'old', null]) assert.deepEqual(normalizeAppearance(raw), DEFAULTS);
  assert.deepEqual(normalizeAppearance({ textSize: Infinity, ideFont: 'x; color: red', tint: 'url(x)', statusBar: 0 }), DEFAULTS);
  const value = normalizeAppearance({ ideFont: ' Georgia ', textSize: 40, codeSize: 9, contrast: 49, strength: 80, tinted: true });
  assert.deepEqual(value, { ...DEFAULTS, ideFont: 'Georgia', textSize: 20, codeSize: 10, contrast: 50, strength: 35, tinted: true });
  assert.deepEqual(normalizeAppearance({ ...value, ...CHAT_DEFAULTS }), { ...DEFAULTS, ideFont: 'Georgia', strength: 35, tinted: true });
});
