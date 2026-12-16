// The composer's text field is uncontrolled (composer-value.ts): typing stays in the field, and every other change of
// the draft is written through writeComposerValue, which tells ComposerFit before paint. A stand-in field records
// what is written to it, in order, the way the browser would see it.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { onComposerValueWritten, writeComposerValue } from '../src/composer-value.ts';

function field(initial = '') {
  const writes: string[] = [];
  let value = initial; let text = initial;
  const node = {
    get value() { return value; },
    set value(next: string) { writes.push(`value=${next}`); value = next; },
    get defaultValue() { return text; },
    set defaultValue(next: string) { writes.push(`defaultValue=${next}`); text = next; value = next; },
  };
  return { node: node as unknown as HTMLTextAreaElement, writes };
}

test('a draft that already matches the field writes nothing and tells no one', () => {
  const { node, writes } = field('hello');
  let heard = 0;
  onComposerValueWritten(node, () => { heard += 1; });
  assert.equal(writeComposerValue(node, 'hello'), false);
  assert.deepEqual(writes, []);
  assert.equal(heard, 0);
});

test('a draft changed in code (Send clearing it, dictation) is written as the value and heard once', () => {
  const { node, writes } = field('perf check');
  const heard: string[] = [];
  onComposerValueWritten(node, () => heard.push(node.value));
  assert.equal(writeComposerValue(node, ''), true);
  assert.deepEqual(writes, ['value=']);
  assert.deepEqual(heard, ['']);
});

test('a new field gets its draft as initial text, then the same value, as React creates a controlled field', () => {
  const { node, writes } = field('');
  assert.equal(writeComposerValue(node, 'draft kept', { mount: true }), true);
  // initial text first (the caret stays at the start), then the value React's change tracking hears
  assert.deepEqual(writes, ['defaultValue=draft kept', 'value=draft kept']);
  assert.equal(node.value, 'draft kept');
});

test('listeners are per field and leave when told', () => {
  const a = field('a'); const b = field('b');
  let heardA = 0; let heardB = 0;
  const offA = onComposerValueWritten(a.node, () => { heardA += 1; });
  onComposerValueWritten(b.node, () => { heardB += 1; });
  writeComposerValue(a.node, 'a2');
  offA();
  writeComposerValue(a.node, 'a3');
  writeComposerValue(b.node, 'b2');
  assert.equal(heardA, 1);
  assert.equal(heardB, 1);
});

test('the composer field is not a controlled textarea, and ComposerFit hears written drafts', () => {
  const widget = readFileSync('packages/composer-voice/lift/src/shared/control-dock-widgets/TextComposerWidget.tsx', 'utf8');
  const textarea = widget.slice(widget.indexOf('<textarea'), widget.indexOf('/>', widget.indexOf('<textarea')));
  assert.doesNotMatch(textarea, /\bvalue=/, 'a value prop makes React rewrite the field\'s text node on every keystroke');
  assert.doesNotMatch(textarea, /\bdefaultValue=/, 'a defaultValue prop is written by React on every render');
  assert.match(widget, /writeComposerValue\(/);
  assert.match(readFileSync('packages/composer-voice/src/ComposerFit.tsx', 'utf8'), /onComposerValueWritten\(textarea/);
});
