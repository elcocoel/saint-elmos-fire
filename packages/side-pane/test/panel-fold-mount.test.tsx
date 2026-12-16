// Performance: a folded fold's rows leave the page once its height has run in, and come back the moment
// it opens; a workspace's hidden and closed folds stay open or closed while the workspace is folded away.
import assert from 'node:assert/strict';
import test from 'node:test';

import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

import { Fold, OrcaPanel } from '../src/OrcaPanel.tsx';
import { LifecycleContext, type ChatLifecycle } from '@elmo/chat-lifecycle/lifecycle-context.ts';
import type { OrcaTree, TreeChat } from '@elmo/orca-client/orca-tree.ts';

test('closing, the rows stay until the fold\'s height transition has finished; opening, they are there at once', async () => {
  let finish!: () => void;
  const finished = new Promise<void>((resolve) => { finish = resolve; });
  const scope = globalThis as Record<string, unknown>;
  const before = scope.getComputedStyle;
  scope.getComputedStyle = () => ({ height: '0px' });
  try {
    const fold = { getAnimations: () => [{ transitionProperty: 'height', finished }] };
    let renderer!: TestRenderer.ReactTestRenderer;
    const draw = (open: boolean) => <Fold open={open}><span className="row">row</span></Fold>;
    const rows = () => renderer.root.findAll((n) => n.props.className === 'row').length;
    act(() => { renderer = TestRenderer.create(draw(true), { createNodeMock: () => fold }); });
    assert.equal(rows(), 1);
    act(() => renderer.update(draw(false)));
    assert.equal(rows(), 1, 'still there while the height runs in');
    assert.equal(renderer.root.findByProps({ className: 'fm-fold' }).props['data-folded'], '');
    await act(async () => { finish(); await finished; await Promise.resolve(); });
    assert.equal(rows(), 0, 'gone once it has');
    act(() => renderer.update(draw(true)));
    assert.equal(rows(), 1, 'back in the same frame it opens');
  } finally {
    scope.getComputedStyle = before;
  }
});

test('opening again before the close finished keeps the rows, and the late finish does not take them', async () => {
  let finish!: () => void;
  const finished = new Promise<void>((resolve) => { finish = resolve; });
  const scope = globalThis as Record<string, unknown>;
  const before = scope.getComputedStyle;
  scope.getComputedStyle = () => ({ height: '0px' });
  try {
    const fold = { getAnimations: () => [{ transitionProperty: 'height', finished }] };
    let renderer!: TestRenderer.ReactTestRenderer;
    const draw = (open: boolean) => <Fold open={open}><span className="row">row</span></Fold>;
    const rows = () => renderer.root.findAll((n) => n.props.className === 'row').length;
    act(() => { renderer = TestRenderer.create(draw(true), { createNodeMock: () => fold }); });
    act(() => renderer.update(draw(false)));
    act(() => renderer.update(draw(true)));
    await act(async () => { finish(); await finished; await Promise.resolve(); });
    assert.equal(rows(), 1);
  } finally {
    scope.getComputedStyle = before;
  }
});

const NOW = 1794785437832;
const chat = (sessionId: string, extra: Partial<TreeChat> = {}): TreeChat => ({
  sessionId, title: `Title ${sessionId}`, agent: 'codex', state: 'done', background: false, outcome: 'success',
  lastActiveAt: NOW - 60_000, selectable: true, ...extra,
});
const TREE: OrcaTree = {
  capturedAt: NOW, selected: null,
  projects: [{ id: 'p1', name: 'Fire', lastActiveAt: NOW, workspaces: [
    { id: 'w1', name: 'Fire', status: null, lastActivityAt: null, unread: false, pinned: false, unregistered: false,
      chats: [chat('codex_open')], hidden: [chat('codex_hidden')],
      closed: [{ sessionId: 'codex_closed', title: 'Closed', agent: 'codex', model: null, lastActiveAt: NOW - 60_000, messageCount: 2, selectable: true }] },
  ] }],
};
const lifecycle = { requestClose() {}, reopen() {}, startIn() {}, openInOrca() {}, show() {}, pending: new Set() } as unknown as ChatLifecycle;

test('a workspace\'s hidden and closed folds keep their state while the workspace is folded away', () => {
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => {
    renderer = TestRenderer.create(<LifecycleContext.Provider value={lifecycle}>
      <OrcaPanel tree={TREE} error={null} selectedId={null} onSelect={() => {}} />
    </LifecycleContext.Provider>);
  });
  const find = (pred: (n: TestRenderer.ReactTestInstance) => boolean) => renderer.root.findAll(pred);
  const click = (node: TestRenderer.ReactTestInstance) => act(() => { node.props.onClick({ stopPropagation() {}, currentTarget: { blur() {} } }); });
  const hiddenRows = () => find((n) => n.type === 'button' && n.props['data-hidden-session-id']).length;
  const closedRows = () => find((n) => n.type === 'button' && n.props['data-closed-session-id']).length;
  assert.equal(hiddenRows(), 0);
  click(find((n) => n.type === 'button' && /fm-row--hidden-head/.test(n.props.className ?? ''))[0]);
  assert.equal(hiddenRows(), 1);
  const workspace = () => find((n) => n.type === 'button' && /fm-row--workspace/.test(n.props.className ?? ''))[0];
  click(workspace());
  assert.equal(hiddenRows(), 0, 'folded away with its workspace');
  assert.equal(find((n) => n.type === 'button' && n.props['data-session-id'] === 'codex_open').length, 0);
  click(workspace());
  assert.equal(hiddenRows(), 1, 'the hidden fold is still open');
  assert.equal(closedRows(), 0, 'the closed fold is still closed');
});
