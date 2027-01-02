// A chat's task list on the card between agents (OrcaDockedTaskList.tsx): the top line, the order under it, the lights.
import assert from 'node:assert/strict';
import test from 'node:test';

import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

import { OrcaTaskCard } from '../src/orca/components/native-chat/OrcaDockedTaskList.tsx';

type Node = TestRenderer.ReactTestInstance;

type Step = readonly [words: string, status: string];
const listOf = (steps: readonly Step[], more: object = {}) => ({ tasks: steps.map(([content, status]) => ({ content, status })), ...more }) as never;
const DONE = 'completed', NOW = 'in_progress', NEXT = 'pending';

const draw = (list: never, working = true, open = true) => {
  let drawn!: TestRenderer.ReactTestRenderer;
  act(() => { drawn = TestRenderer.create(<OrcaTaskCard list={list} agent="claude" working={working} />); });
  if (open) act(() => byClass(drawn.root, 'fm-agent-card-toggle')[0]!.props.onClick());
  return drawn.root;
};
const byClass = (root: Node, name: string) => root.findAll((n) => typeof n.type === 'string' && String(n.props.className ?? '').split(' ').includes(name));
const lights = (root: Node) => byClass(root, 'fm-dot').map((n) => n.props['data-s']);
/** What stands on the card from top to bottom: each step's words, and the line. */
const shown = (root: Node) => root.findAll((n) => typeof n.type === 'string' && /fm-tasks-(words|line)/.test(n.props.className ?? ''))
  .map((n) => (n.props.className === 'fm-tasks-line' ? '—' : n.children.at(-1)));
const top = (root: Node) => JSON.stringify([byClass(root, 'fm-agent-card-head')[0]!.findAllByType('div')[1]!.findAllByType('span')
  .map((n) => [n.props.className, n.props['data-s'], n.children.filter((c) => typeof c === 'string')]), byClass(root, 'fm-tasks-count')[0]!.children.join('')]);

test('closed, the card is its top line: one light, the step in hand, the number', () => {
  const root = draw(listOf([['Read', DONE], ['Sort', NOW], ['Write', NEXT]]), true, false);
  assert.deepEqual([shown(root), lights(root), byClass(root, 'fm-tasks-count')[0]!.children.join('')], [['Sort'], ['working'], '1/3']);
});

test('open, the same top line, then what is to come, a line, and what is finished', () => {
  const list = listOf([['Read', DONE], ['Count', NEXT], ['Sort', NOW], ['Write', NEXT]]);
  const root = draw(list);
  assert.deepEqual([shown(root), lights(root)], [['Sort', 'Count', 'Write', '—', 'Read'], ['working', 'idle', 'idle', 'done']]);
  assert.equal(top(root), top(draw(list, true, false)));
});

test('the finished steps stand in the order they were finished; one the chat does not tell of, in the app\'s', () => {
  const steps: Step[] = [['Read', DONE], ['Sort', 'failed'], ['Count', 'skipped'], ['Write', NEXT]];
  assert.deepEqual(shown(draw(listOf(steps, { finished: ['Count', 'Read'] }))), ['Write', '—', 'Count', 'Read', 'Sort']);
  const root = draw(listOf(steps));
  assert.deepEqual([shown(root), lights(root)], [['Write', '—', 'Read', 'Sort', 'Count'], ['idle', 'done', 'failed', 'idle']]);
});

test('no line when nothing is finished, or everything, which stands in the app\'s order', () => {
  assert.deepEqual(shown(draw(listOf([['Read', NEXT], ['Sort', NEXT]]))), ['Read', 'Sort']);
  assert.deepEqual(shown(draw(listOf([['Read', DONE], ['Sort', DONE]], { finished: ['Sort', 'Read'] }))), ['Read', 'Sort']);
});

test('only the light of the step in hand breathes, while the chat works; the logo never', () => {
  const list = listOf([['Read', DONE], ['Sort', NOW]]);
  assert.deepEqual([lights(draw(list, true)), lights(draw(list, false))], [['working', 'done'], ['monitoring', 'done']]);
  assert.equal(byClass(draw(list), 'fm-agent-card-avatar')[0]!.props['data-working'], undefined);
});
