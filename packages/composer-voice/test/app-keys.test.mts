// Which keys of a real keyboard Fire for iPad passes on while its own message box has them (native-box/app-keys.ts).
import assert from 'node:assert/strict';
import test from 'node:test';

import { appChords } from '../src/native-box/app-keys.ts';

test('the app is told Fire’s shortcuts, and no key the text needs', () => {
  const chords = appChords('darwin');
  for (const chord of ['Meta+KeyD', 'Meta+KeyF', 'Meta+BracketRight', 'Ctrl+Digit1', 'Ctrl+Digit9']) assert.ok(chords.includes(chord), chord);
  assert.equal(new Set(chords).size, chords.length);
  for (const chord of chords) assert.match(chord, /^((Ctrl|Alt|Shift|Meta)\+)+\w+$/, chord);
  // A letter, Return or an arrow by itself, or with Shift, is the text's.
  assert.deepEqual(chords.filter((chord) => !/(Ctrl|Alt|Meta)\+/.test(chord)), []);
});
