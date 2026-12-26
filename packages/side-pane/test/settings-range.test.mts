// A number with a known range (src/SettingsRange.tsx): a slider with its value, both ends and Reset when the range has
// at most 100 steps; a fraction the app shows as a percent reads as one; a wider range stays a number field.
import assert from 'node:assert/strict';
import test from 'node:test';
import { numberText, rangeOf } from '../src/settings-range.ts';
import type { SettingField } from '../src/settings-form.ts';

const number = (extra: object) => ({ id: 'x', label: 'X', help: '', kind: 'number', ...extra }) as SettingField;

test('a slider for a short known range or a percent; a wide one stays a field', () => {
  assert.deepEqual(rangeOf(number({ percent: true, minimum: 0, maximum: 1 })), { minimum: 0, maximum: 1, step: 0.01 });
  assert.equal(rangeOf(number({ percent: true, minimum: 0.01, maximum: 0.99 }))?.step, 0.01); // whole percents, for ends of its own too
  assert.deepEqual(rangeOf(number({ integer: true, minimum: 1, maximum: 10 })), { minimum: 1, maximum: 10, step: 1 });
  assert.equal(rangeOf(number({ integer: true, minimum: 1, maximum: 4096 })), undefined);
  assert.equal(rangeOf(number({ minimum: 1 })), undefined);
  assert.equal(rangeOf({ id: 'x', label: 'X', help: '', kind: 'toggle' }), undefined);
});

test('values in the unit the app means', () => {
  assert.equal(numberText(number({ percent: true }), 0.5), '50%');
  assert.equal(numberText(number({ unit: 'minutes' }), 30), '30 minutes');
  assert.equal(numberText(number({}), 0.1 + 0.2), '0.3');
});
