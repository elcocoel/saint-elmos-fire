// The pane tab and panel row share one activity mark. Queued audio is a separate Fire feature.
import assert from 'node:assert/strict';
import test from 'node:test';

import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

import { PaneTabMarks } from '../src/PaneTabMarks.tsx';
import { ChatRowContent } from '../src/ChatRowContent.tsx';
import type { TreeChat } from '@elmo/orca-client/orca-tree.ts';

const chat = (extra: Partial<TreeChat> = {}): TreeChat => ({
  sessionId: 'codex_a', title: 'A', agent: 'codex', state: 'done', background: false, outcome: 'success',
  lastActiveAt: 1, selectable: true, ...extra,
});

function marks(of: TreeChat, voiceOn: boolean) {
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => { renderer = TestRenderer.create(<PaneTabMarks chat={of} voiceOn={voiceOn} />); });
  const root = renderer.root;
  return {
    dot: root.findAll((n) => n.props?.className === 'fm-dot').map((n) => n.props['data-s']),
    unheard: root.findAll((n) => n.props?.title === 'Audio queued — select to play').length,
  };
}

test('an unheard reply in a chat the voice is not on: its tab shows Fire\'s unheard dot, as its panel row does', () => {
  assert.deepEqual(marks(chat({ unheard: true }), false), { dot: [], unheard: 1 });
  assert.deepEqual(marks(chat({ unheard: true, state: 'working' }), false), { dot: ['working'], unheard: 1 }, 'beside the live state');
});

test('the chat the voice is on never shows it (selecting it speaks the reply), nor does a heard chat', () => {
  assert.deepEqual(marks(chat({ unheard: true }), true), { dot: [], unheard: 0 });
  assert.deepEqual(marks(chat({ state: 'waiting' }), false), { dot: ['waiting'], unheard: 0 });
});

const completion: NonNullable<TreeChat['attention']> = {
  id: 'turn', kind: 'turnCompleted', outcome: 'failure', at: 1, prompt: 'Check the answer.',
};
const prompt: NonNullable<TreeChat['attention']> = {
  id: 'prompt', kind: 'prompt', at: 1, prompt: 'Check the answer.',
};

function activityMarks(of: TreeChat) {
  const surfaces = [
    <ChatRowContent sessionId={of.sessionId} glyph={null} title={of.title} chat={of} />,
    <PaneTabMarks chat={of} voiceOn={false} />,
  ];
  return surfaces.map((surface) => {
    let renderer!: TestRenderer.ReactTestRenderer;
    act(() => { renderer = TestRenderer.create(surface); });
    return renderer.root.findAll((node) => node.type === 'span'
      && (node.props.className === 'fm-dot' || node.props.role === 'img'))
      .map((node) => node.props.title);
  });
}

test('an unread failed completion uses the bell in both surfaces, and returns to the failure ring when read', () => {
  const unread = 'Unread agent failure · Check the answer.';
  assert.deepEqual(activityMarks(chat({ outcome: 'failure', attention: completion })), [[unread], [unread]]);
  assert.deepEqual(activityMarks(chat({ outcome: 'failure' })), [['Done · failed'], ['Done · failed']]);
});

test('a waiting prompt uses only the existing waiting indicator with its context', () => {
  const waiting = 'Waiting · needs an answer · Check the answer.';
  assert.deepEqual(activityMarks(chat({ state: 'waiting', attention: prompt })), [[waiting], [waiting]]);
});

test('active work takes precedence over an older unread completion on both surfaces', () => {
  assert.deepEqual(activityMarks(chat({ state: 'working', attention: completion })), [['Working'], ['Working']]);
});
