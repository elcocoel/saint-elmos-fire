// A list setting as rows the user adds to and removes from (src/SettingsListRows.tsx), never one text box with one item
// per line; read-only shows the rows without buttons.
import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { SettingsListRows } from '../src/SettingsListRows.tsx';

function render(items: string[], enabled = true) {
  const edits: string[][] = [];
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => {
    renderer = TestRenderer.create(<SettingsListRows label="Include Directories" items={items} enabled={enabled}
      edit={next => edits.push(next)} />, { createNodeMock: () => ({ focus() {} }) });
  });
  return { root: renderer.root, edits };
}
const trigger = { querySelector: () => ({}) };

test('each item is a row with its own Remove; Add appends one item', () => {
  const { root, edits } = render(['~/a', '~/b']);
  assert.deepEqual(root.findAllByType('code').map((code: { children: unknown[] }) => code.children[0]), ['~/a', '~/b']);
  assert.equal(root.findAllByType('textarea').length, 0);
  act(() => root.findByProps({ 'aria-label': 'Remove ~/a' }).props.onClick({ currentTarget: {} }));
  assert.deepEqual(edits.at(-1), ['~/b']);
  const input = root.findByProps({ 'aria-label': 'Add to Include Directories' });
  act(() => input.props.onChange({ target: { value: '  ~/c ' } }));
  act(() => root.findByType('form').props.onSubmit({ preventDefault() {}, currentTarget: trigger }));
  assert.deepEqual(edits.at(-1), ['~/a', '~/b', '~/c']);
});

test('an empty entry or one already listed is not added', () => {
  const { root, edits } = render(['~/a']);
  const input = root.findByProps({ 'aria-label': 'Add to Include Directories' });
  act(() => input.props.onChange({ target: { value: '~/a' } }));
  assert.equal(root.findByProps({ type: 'submit' }).props.disabled, true);
  act(() => root.findByType('form').props.onSubmit({ preventDefault() {}, currentTarget: trigger }));
  assert.deepEqual(edits, []);
});

test('read-only: the rows, no Remove, no Add', () => {
  const { root } = render(['~/a'], false);
  assert.equal(root.findAllByType('button').length, 0);
  assert.equal(root.findAllByType('form').length, 0);
});
