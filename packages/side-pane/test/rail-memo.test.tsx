// The rail's buttons render only when what they draw changes: the window's shell renders on
// almost every change, and every rail button and its tooltip rendered with it.
import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement, useReducer, type ReactElement } from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { sameSectionButton, HomeSectionRail } from '../src/HomeSections';

const section = (id: string, extra: object = {}) => ({ id, label: id, icon: 'chat', placement: 'right', ...extra }) as never;

test('a button is the same when its section draws the same, whatever the object', () => {
  const onSelect = () => {};
  const a = { section: section('explorer'), active: false, onSelect, tooltipSide: 'right' as const };
  assert.ok(sameSectionButton(a, { ...a, section: section('explorer', { order: 3 }) }));
  assert.ok(!sameSectionButton(a, { ...a, active: true }));
  assert.ok(!sameSectionButton(a, { ...a, section: section('explorer', { label: 'Files' }) }));
  assert.ok(!sameSectionButton(a, { ...a, onSelect: () => {} }));
  assert.ok(!sameSectionButton(a, { ...a, tooltipSide: 'left' }));
});

test('the rail keeps its buttons while its parent renders again, and a click runs the latest handler', async () => {
  const picked: string[] = [];
  let bump: () => void = () => {};
  function Shell(): ReactElement {
    const [n, inc] = useReducer((x: number) => x + 1, 0);
    bump = inc;
    // a new array of new section objects and a new handler on every render, as the shell makes them
    return createElement(HomeSectionRail, { label: 'tools', sections: [section('explorer'), section('search')], active: undefined,
      onSelect: (s: { id: string }) => { picked.push(`${s.id}@${n}`); } });
  }
  let root!: TestRenderer.ReactTestRenderer;
  await act(async () => { root = TestRenderer.create(createElement(Shell)); });
  const button = () => root.root.find((node: TestRenderer.ReactTestInstance) => node.type === 'button' && node.props['data-home-section'] === 'explorer');
  const click = button().props.onClick;
  await act(async () => { bump(); bump(); });
  // a memoised button did not render: its element (and so its click handler) is the one of the first render
  assert.equal(button().props.onClick, click);
  await act(async () => { button().props.onClick(); });
  assert.deepEqual(picked, ['explorer@2'], 'the click ran the handler of the latest render');
  await act(async () => root.unmount());
});
