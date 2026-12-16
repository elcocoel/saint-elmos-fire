// Performance: a workspace's hidden and closed folds draw again only when what they show changed (the
// worst case, every workspace open, drew both for every workspace on every panel change). Counted through React's
// devtools hook, as the rows are (panel-memo.test.tsx).
import { take } from './render-counter.ts';
import assert from 'node:assert/strict';
import test from 'node:test';

import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

import { OrcaPanel, sameSubFolds } from '../src/OrcaPanel.tsx';
import { LifecycleContext, type ChatLifecycle } from '@elmo/chat-lifecycle/lifecycle-context.ts';
import type { OrcaTree, TreeChat, TreeClosedChat } from '@elmo/orca-client/orca-tree.ts';

const NOW = 1794785437832;
const H = 3_600_000;
const chat = (sessionId: string, extra: Partial<TreeChat> = {}): TreeChat => ({
  sessionId, title: `Title ${sessionId}`, agent: 'codex', state: 'done', background: false, outcome: 'success',
  lastActiveAt: NOW - H, selectable: true, ...extra,
});
const closed = (sessionId: string, extra: Partial<TreeClosedChat> = {}): TreeClosedChat => ({
  sessionId, title: `Closed ${sessionId}`, agent: 'codex', model: null, lastActiveAt: NOW - 2 * H, messageCount: 3, selectable: true, ...extra,
});
const ws = (id: string, chats: TreeChat[], hidden: TreeChat[], gone: TreeClosedChat[]) => ({
  id, name: id, status: null, lastActivityAt: null, unread: false, pinned: false, unregistered: false, chats, hidden, closed: gone,
});
const TREE: OrcaTree = {
  capturedAt: NOW, selected: null,
  projects: [{ id: 'p1', name: 'Fire', lastActiveAt: NOW, workspaces: [
    ws('w1', [chat('codex_a')], [chat('codex_h1')], [closed('codex_c1')]),
    ws('w2', [chat('codex_b')], [chat('codex_h2')], [closed('codex_c2')]),
  ] }],
};
type Mutable = { -readonly [K in keyof TreeOrcaWorkspace]: TreeOrcaWorkspace[K] };
type TreeOrcaWorkspace = OrcaTree['projects'][number]['workspaces'][number];
const fresh = (tree: OrcaTree, change?: (w: Record<string, Mutable>) => void, later = 1000): OrcaTree => {
  const copy = JSON.parse(JSON.stringify(tree)) as OrcaTree;
  change?.(Object.fromEntries(copy.projects[0].workspaces.map((w) => [w.id, w as Mutable])));
  return { ...copy, capturedAt: copy.capturedAt + later };
};
const lifecycle = { requestClose() {}, reopen() {}, startIn() {}, openInOrca() {}, show() {}, pending: new Set() } as unknown as ChatLifecycle;
const panel = (tree: OrcaTree) => (
  <LifecycleContext.Provider value={lifecycle}>
    <OrcaPanel tree={tree} error={null} selectedId={null} onSelect={() => {}} />
  </LifecycleContext.Provider>
);
const drawn = () => take('SubFolds').map((props) => props.workspaceId as string).sort();

test('a new tree with the same folds draws none of them', () => {
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => { renderer = TestRenderer.create(panel(TREE)); });
  assert.deepEqual(drawn(), ['w1', 'w2']);
  act(() => renderer.update(panel(fresh(TREE))));
  assert.deepEqual(drawn(), []);
  act(() => renderer.update(panel(fresh(TREE, (w) => { (w.w1.chats as TreeChat[])[0] = { ...w.w1.chats[0], title: 'other' }; }))));
  assert.deepEqual(drawn(), [], 'an ordinary chat\'s change is no fold\'s business');
});

test('each thing a fold shows draws that workspace\'s folds again, and only those', () => {
  let renderer!: TestRenderer.ReactTestRenderer;
  let tree = TREE;
  act(() => { renderer = TestRenderer.create(panel(tree)); });
  take('SubFolds');
  const label = (kind: 'hidden' | 'closed') => renderer.root.findAll((n) => n.type === 'button' && new RegExp(`fm-row--${kind}-head`).test(n.props.className ?? ''))
    .map((n) => n.findByProps({ className: 'fm-label' }).children.join(''));
  const changes: [string, (w: Record<string, Mutable>) => void, () => void][] = [
    ['a hidden chat more', (w) => { w.w2.hidden = [...(w.w2.hidden ?? []), chat('codex_h3')]; }, () => assert.deepEqual(label('hidden'), ['1 hidden', '2 hidden'])],
    ['a hidden chat\'s state', (w) => { w.w2.hidden = w.w2.hidden!.map((c) => ({ ...c, state: 'blocked' as const })); }, () => assert.ok(renderer.root.findAll((n) => n.props.className === 'fm-dot' && n.props['data-s'] === 'blocked').length)],
    ['a hidden chat\'s title', (w) => { w.w2.hidden = w.w2.hidden!.map((c) => ({ ...c, title: 'Renamed' })); }, () => {}],
    ['a closed chat more', (w) => { w.w2.closed = [...(w.w2.closed ?? []), closed('codex_c3')]; }, () => assert.deepEqual(label('closed'), ['1 closed', '2 closed'])],
    ['a closed chat\'s messages', (w) => { w.w2.closed = w.w2.closed!.map((c) => ({ ...c, messageCount: 9 })); }, () => {}],
    ['a hidden chat\'s age', (w) => { w.w2.hidden = w.w2.hidden!.map((c) => ({ ...c, lastActiveAt: NOW - 3 * H })); }, () => {}],
  ];
  for (const [what, change, check] of changes) {
    tree = fresh(tree, change);
    act(() => renderer.update(panel(tree)));
    assert.deepEqual(drawn(), ['w2'], what);
    check();
  }
  // opening one fold draws that workspace's folds, no other
  const head = renderer.root.findAll((n) => n.type === 'button' && /fm-row--closed-head/.test(n.props.className ?? ''))[1];
  act(() => { head.props.onClick({ stopPropagation() {}, currentTarget: { blur() {} } }); });
  assert.deepEqual(drawn(), ['w2']);
  assert.equal(renderer.root.findAll((n) => n.type === 'button' && n.props['data-closed-session-id']).length, 2, 'w2\'s two; w1\'s fold stays closed');
});

test('the clock moving on draws a fold only when one of its ages reads differently', () => {
  const base = { workspaceId: 'w', hidden: [chat('codex_h', { lastActiveAt: NOW - 90 * 60_000 })], closed: [closed('codex_c')], depth: 1,
    now: NOW, hiddenOpen: false, closedOpen: false, toggle: () => {} };
  assert.equal(sameSubFolds(base, { ...base, now: NOW + 1000 }), true, '1.5 h ago still reads 2h');
  assert.equal(sameSubFolds(base, { ...base, now: NOW + 60 * 60_000 }), false, 'an hour on, it reads 3h');
  for (const [name, change] of [['depth', { depth: 2 }], ['hiddenOpen', { hiddenOpen: true }], ['closedOpen', { closedOpen: true }],
    ['toggle', { toggle: () => {} }], ['workspaceId', { workspaceId: 'x' }], ['hidden', { hidden: [] }], ['closed', { closed: undefined }]] as const) {
    assert.equal(sameSubFolds(base, { ...base, ...change }), false, name);
  }
});
