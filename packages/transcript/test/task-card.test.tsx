// A chat's task list on the card between agents (OrcaDockedTaskList.tsx): which light each task has, and that only a
// working chat's breathes.
import assert from 'node:assert/strict';
import test from 'node:test';

import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

import { OrcaTaskCard } from '../src/orca/components/native-chat/OrcaDockedTaskList.tsx';

type Node = TestRenderer.ReactTestInstance;

const tasks = (...rest: string[]) => ({ tasks: [{ content: 'Read', status: 'completed' }, { content: 'Sort', status: 'in_progress' },
  ...rest.map((content) => ({ content, status: 'pending' }))] }) as never;

const draw = (list: never, working: boolean) => {
  let drawn!: TestRenderer.ReactTestRenderer;
  act(() => { drawn = TestRenderer.create(<OrcaTaskCard list={list} agent="claude" working={working} />); });
  return drawn.root;
};
const byClass = (root: Node, name: string) => root.findAll((n) => n.props.className === name);
const press = (root: Node) => act(() => byClass(root, 'fm-agent-card-toggle')[0]!.props.onClick());
const lights = (root: Node) => byClass(root, 'fm-dot').map((n) => n.props['data-s']);
const count = (root: Node) => byClass(root, 'fm-tasks-count').map((n) => n.children.join(''));
const logoBreathes = (root: Node) => byClass(root, 'fm-agent-card-avatar')[0]!.props['data-working'] === '';

test('closed, the row has a light for each task and says the one in hand', () => {
  const root = draw(tasks('Write'), true);
  assert.deepEqual([lights(root), count(root), logoBreathes(root)], [['done', 'working', 'idle'], [], false]);
  assert.equal(byClass(root, 'fm-agent-card-sender')[0]!.children.join(''), 'Sort');
});

test('open, the tasks stand in the list alone and the row says the number', () => {
  const root = draw(tasks('Write'), true);
  press(root);
  assert.deepEqual([lights(root), count(root), logoBreathes(root)], [['done', 'working', 'idle'], ['1/3'], false]);
  assert.equal(byClass(root, 'fm-agent-card-sender').length, 0);
});

test('a list of more than ten says its number closed too, and the logo breathes', () => {
  const root = draw(tasks(...'abcdefghi'), true);
  assert.deepEqual([lights(root), count(root), logoBreathes(root)], [[], ['1/11'], true]);
});

test('a chat that stopped has nothing that breathes', () => {
  const root = draw(tasks('Write'), false);
  assert.deepEqual([lights(root), logoBreathes(root)], [['done', 'monitoring', 'idle'], false]);
});
