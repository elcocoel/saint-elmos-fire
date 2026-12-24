// A list setting as rows the user adds to and removes from (src/settings/parts.tsx, SettingsList), never one text box with
// one item per line; read-only shows the rows without buttons.
import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { SettingsList } from '../src/settings/parts.tsx';

type Node = { children: unknown[]; props: Record<string, any> };

function render(items: string[], enabled = true, choices?: { label: string; value: string }[]) {
  const edits: string[][] = [];
  let renderer!: { root: { findAllByType(type: string): Node[]; findByProps(props: object): Node } };
  act(() => {
    renderer = TestRenderer.create(<SettingsList label="Include Directories" items={items} enabled={enabled} choices={choices}
      edit={next => edits.push(next)} />, { createNodeMock: () => ({ focus() {} }) });
  });
  const root = renderer.root;
  const buttons = () => root.findAllByType('button');
  return { root, edits, remove: (item: string) => buttons().find(node => node.props['aria-label'] === `Remove ${item}`)!,
    add: () => buttons().find(node => node.children.includes('Add'))!, field: () => root.findAllByType('input')[0]! };
}
const press = { currentTarget: {}, nativeEvent: { isTrusted: true } };

test('each item is a row with its own Remove; Add appends one item', () => {
  const { root, edits, remove, add, field } = render(['~/a', '~/b']);
  assert.deepEqual(root.findAllByType('code').map(code => code.children[0]), ['~/a', '~/b']);
  assert.equal(root.findAllByType('textarea').length, 0);
  act(() => remove('~/a').props.onClick(press));
  assert.deepEqual(edits.at(-1), ['~/b']);
  act(() => field().props.onChange({ target: { value: '  ~/c ' } }));
  act(() => add().props.onClick(press));
  assert.deepEqual(edits.at(-1), ['~/a', '~/b', '~/c']);
});

test('Enter in the field adds too, and never sends a form around the list', () => {
  const { edits, field } = render([]);
  act(() => field().props.onChange({ target: { value: '~/c' } }));
  let stopped = false;
  act(() => field().props.onKeyDown({ key: 'Enter', nativeEvent: { isComposing: false }, currentTarget: {}, preventDefault() { stopped = true; } }));
  assert.deepEqual(edits, [['~/c']]);
  assert.ok(stopped);
});

test('an empty entry or one already listed is not added', () => {
  const { edits, add, field } = render(['~/a']);
  act(() => field().props.onChange({ target: { value: '~/a' } }));
  assert.equal(add().props.disabled, true);
  act(() => field().props.onKeyDown({ key: 'Enter', nativeEvent: { isComposing: false }, currentTarget: {}, preventDefault() {} }));
  assert.deepEqual(edits, []);
});

test('read-only: the rows, no Remove, no Add', () => {
  const { root } = render(['~/a'], false);
  assert.equal(root.findAllByType('button').length, 0);
  assert.equal(root.findAllByType('input').length, 0);
});

test('a list the app has choices for is picked from them: no box to type in', () => {
  const { root } = render(['fake/one'], true, [{ label: 'One', value: 'fake/one' }, { label: 'Two', value: 'fake/two' }]);
  const pick = () => root.findAllByType('button').find(node => node.props['aria-haspopup'])!;
  assert.equal(root.findAllByType('input').length, 0);
  assert.equal(pick().props['aria-disabled'], false);
  const all = render(['fake/one'], true, [{ label: 'One', value: 'fake/one' }]);
  assert.equal(all.root.findAllByType('button').find(node => node.props['aria-haspopup'])!.props['aria-disabled'], true);
});
