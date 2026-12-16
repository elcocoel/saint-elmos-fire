// The IME Enter guard on Fire's composer (composer-text-pieces.ts), as Orca 1.4.309 has it:
//   src/renderer/src/lib/text-input/ime/ime-composition-keyboard-event.ts (isImeOwnedKeyboardEvent: isComposing or
//   keyCode 229, on the event or its nativeEvent) and the first lines of
//   src/renderer/src/components/native-chat/composer/editor/use-native-chat-composer-keydown.ts (a composing ref,
//   the event's isComposing or keyCode 229: Enter's default stopped, and nothing else of the composer's runs).
// On main, Enter while an input method composes reaches the lifted Enter-to-send and the half-typed word goes out.
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

import { composerComposition, composerImeKey } from '../src/composer-text-pieces.ts';
import { isComposerSubmitKey } from '../lift/src/viewmodels/composer-submit.ts';

const field = (selector = 'textarea.se-composer-textarea') => ({ matches: (s: string) => s === selector });

function key(target: object, key: string, init: { isComposing?: boolean; keyCode?: number; shiftKey?: boolean } = {}) {
  const seen = { prevented: false, stopped: false };
  const event = {
    target, key, keyCode: init.keyCode ?? 0, isComposing: init.isComposing ?? false, shiftKey: init.shiftKey ?? false,
    preventDefault: () => { seen.prevented = true; },
    stopImmediatePropagation: () => { seen.stopped = true; },
  };
  return { event: event as unknown as KeyboardEvent, seen };
}

test('the bug on main: the lifted Enter-to-send reads a composing Enter as Send', () => {
  // isComposerSubmitKey looks at key and Shift only, so an IME's committing Enter is a send.
  assert.equal(isComposerSubmitKey({ key: 'Enter', shiftKey: false }), true);
});

test('Enter while composing (isComposing) is the input method\'s: default stopped, no Fire listener sees it', () => {
  const box = field();
  const { event, seen } = key(box, 'Enter', { isComposing: true });
  assert.equal(composerImeKey(event), true);
  assert.deepEqual(seen, { prevented: true, stopped: true });
});

test('Enter with keyCode 229 (WebKit\'s committing Enter, isComposing already false) is the input method\'s', () => {
  const { event, seen } = key(field(), 'Enter', { keyCode: 229 });
  assert.equal(composerImeKey(event), true);
  assert.deepEqual(seen, { prevented: true, stopped: true });
});

test('between compositionstart and compositionend every key is the input method\'s; after it, Enter is the user\'s', () => {
  const box = field();
  composerComposition({ type: 'compositionstart', target: box as unknown as EventTarget });
  const during = key(box, 'Enter');
  assert.equal(composerImeKey(during.event), true, 'a browser that reports neither flag: the composing ref holds it');
  assert.deepEqual(during.seen, { prevented: true, stopped: true });
  composerComposition({ type: 'compositionend', target: box as unknown as EventTarget });
  // Hangul and Vietnamese send a bare Enter after compositionend from the same press: that one is the user's.
  const after = key(box, 'Enter');
  assert.equal(composerImeKey(after.event), false);
  assert.deepEqual(after.seen, { prevented: false, stopped: false });
});

test('Escape and the arrows while composing are the input method\'s too; only Enter has its default stopped', () => {
  for (const name of ['Escape', 'ArrowUp', 'ArrowDown', 'Tab']) {
    const { event, seen } = key(field(), name, { isComposing: true });
    assert.equal(composerImeKey(event), true, name);
    assert.deepEqual(seen, { prevented: false, stopped: true }, name);
  }
});

test('keys with no composition, and keys in other fields, are left alone', () => {
  const plain = key(field(), 'Enter');
  assert.equal(composerImeKey(plain.event), false);
  assert.deepEqual(plain.seen, { prevented: false, stopped: false });
  const elsewhere = key(field('input.search'), 'Enter', { isComposing: true });
  assert.equal(composerImeKey(elsewhere.event), false);
  assert.deepEqual(elsewhere.seen, { prevented: false, stopped: false });
});

test('every composer mounts the guard (DraftedComposer, the one path to the field)', () => {
  const floor = readFileSync(new URL('../src/ChatFloor.tsx', import.meta.url), 'utf8');
  assert.match(floor, /function DraftedComposer\([^)]*\) \{\n\s+useComposerTextPieces\(/);
});
