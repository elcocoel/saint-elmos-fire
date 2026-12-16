// Markdown list keys on Fire's composer field (composer-text-pieces.ts), as Orca 1.4.309's composer has them:
//   src/renderer/src/components/native-chat/composer/editor/use-native-chat-composer-keydown.ts (applyMarkdownKey:
//   after an open picker, never with Alt/Cmd/Ctrl, markdownKeyEdit on the value and selection, the edit applied and
//   the key's default stopped) and src/shared/native-chat/input/composer/native-chat-markdown-line-edits.ts.
// Orca's own cases for the edit itself are in orca-markdown-line-edits.test.mts. On main the field has none of this:
// Shift+Enter is a bare newline, Tab leaves the field.
import assert from 'node:assert/strict';
import test from 'node:test';

import { composerListKey } from '../src/composer-text-pieces.ts';

/** A composer textarea with the caret at `|`; execCommand('insertText'/'delete') edits it as a browser does. */
function textarea(marked: string, { picker = false, typing = true } = {}) {
  const caret = marked.indexOf('|');
  const box = {
    value: marked.replace('|', ''), selectionStart: caret, selectionEnd: caret,
    disabled: false, readOnly: false, inputs: 0, typed: [] as string[],
    matches: (s: string) => s === 'textarea.se-composer-textarea',
    hasAttribute: (name: string) => picker && name === 'aria-controls',
    setSelectionRange(start: number, end: number) { box.selectionStart = start; box.selectionEnd = end; },
    dispatchEvent: () => { box.inputs += 1; return true; },
    ownerDocument: {
      execCommand(command: string, _ui: boolean, text = '') {
        if (!typing) return false;
        box.typed.push(command);
        box.value = box.value.slice(0, box.selectionStart) + (command === 'insertText' ? text : '') + box.value.slice(box.selectionEnd);
        box.selectionStart = box.selectionEnd = box.selectionStart + (command === 'insertText' ? text.length : 0);
        box.inputs += 1;
        return true;
      },
    },
  };
  return box;
}
const shown = (box: ReturnType<typeof textarea>) => `${box.value.slice(0, box.selectionStart)}|${box.value.slice(box.selectionEnd)}`;

function press(box: object, key: string, mods: { shiftKey?: boolean; metaKey?: boolean; ctrlKey?: boolean; altKey?: boolean } = {}) {
  const seen = { prevented: false };
  const taken = composerListKey({
    target: box as unknown as EventTarget, key, shiftKey: false, altKey: false, metaKey: false, ctrlKey: false,
    isComposing: false, defaultPrevented: false, ...mods, preventDefault: () => { seen.prevented = true; },
  });
  return { taken, prevented: seen.prevented };
}

test('Shift+Enter on a list item starts the next one, renumbering what follows, as one typed change', () => {
  const bullet = textarea('- milk|');
  assert.deepEqual(press(bullet, 'Enter', { shiftKey: true }), { taken: true, prevented: true });
  assert.equal(shown(bullet), '- milk\n- |');
  assert.deepEqual(bullet.typed, ['insertText'], 'execCommand: the browser keeps it in Undo');
  const numbered = textarea('1. a|\n2. b');
  press(numbered, 'Enter', { shiftKey: true });
  assert.equal(shown(numbered), '1. a\n2. |\n3. b');
  const task = textarea('- [x] done|');
  press(task, 'Enter', { shiftKey: true });
  assert.equal(shown(task), '- [x] done\n- [ ] |');
});

test('Shift+Enter on an empty item ends the list', () => {
  const box = textarea('- one\n- |');
  assert.equal(press(box, 'Enter', { shiftKey: true }).taken, true);
  assert.equal(shown(box), '- one\n|');
  assert.deepEqual(box.typed, ['delete']);
});

test('Tab nests the item under the one above, Shift+Tab brings it back', () => {
  const box = textarea('- a\n- b|');
  assert.deepEqual(press(box, 'Tab'), { taken: true, prevented: true });
  assert.equal(shown(box), '- a\n  - b|');
  assert.deepEqual(press(box, 'Tab', { shiftKey: true }), { taken: true, prevented: true });
  assert.equal(shown(box), '- a\n- b|');
});

test('plain Enter is never taken: it still sends, on a list item too', () => {
  const box = textarea('- milk|');
  assert.deepEqual(press(box, 'Enter'), { taken: false, prevented: false });
  assert.equal(shown(box), '- milk|');
});

test('off a list, Shift+Enter is a plain newline and Tab leaves the field, as before', () => {
  for (const [key, mods] of [['Enter', { shiftKey: true }], ['Tab', {}], ['Tab', { shiftKey: true }]] as const) {
    const box = textarea('hello|');
    assert.deepEqual(press(box, key, mods), { taken: false, prevented: false });
    assert.equal(shown(box), 'hello|');
  }
  // The first item has nothing to nest under.
  assert.equal(press(textarea('- first|'), 'Tab').taken, false);
});

test('an open @ list keeps its keys; Cmd, Ctrl and Alt chords are left to their owners', () => {
  assert.equal(press(textarea('- see @fi|', { picker: true }), 'Enter', { shiftKey: true }).taken, false);
  assert.equal(press(textarea('- a\n- b|', { picker: true }), 'Tab').taken, false);
  for (const mod of ['metaKey', 'ctrlKey', 'altKey'] as const) {
    assert.equal(press(textarea('- milk|'), 'Enter', { shiftKey: true, [mod]: true }).taken, false, mod);
  }
});

test('without execCommand the text is still written, with an input event for the draft and the fit', () => {
  const box = textarea('- milk|', { typing: false });
  assert.equal(press(box, 'Enter', { shiftKey: true }).taken, true);
  assert.equal(shown(box), '- milk\n- |');
  assert.equal(box.inputs, 1);
});
