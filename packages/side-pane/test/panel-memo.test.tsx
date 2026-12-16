// Performance: a live change draws only the rows it changed. A row is
// memoised on what it shows; these tests change each thing a row shows, one at a time, and check that the row draws
// again with it, and that rows whose chat did not change are not drawn at all. Counted through React's own devtools
// hook, so they count real renders.
import { take } from './render-counter.ts';
import assert from 'node:assert/strict';
import test from 'node:test';

import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

import { OrcaPanel, sameChatRow, sameRowChat } from '../src/OrcaPanel.tsx';
import { LifecycleContext, type ChatLifecycle } from '@elmo/chat-lifecycle/lifecycle-context.ts';
import { allChats, type OrcaTree, type PlacedChat, type TreeChat } from '@elmo/orca-client/orca-tree.ts';

const NOW = 1794785437832;
const H = 3_600_000;
const chat = (sessionId: string, state: TreeChat['state'], ago: number, extra: Partial<TreeChat> = {}): TreeChat => ({
  sessionId, title: `Title ${sessionId}`, agent: sessionId.split('_')[0], state, background: false, outcome: 'success',
  lastActiveAt: NOW - ago, selectable: true, ...extra,
});
const ws = (id: string, name: string, chats: TreeChat[]) => ({ id, name, status: 'in-progress', lastActivityAt: null, unread: false, pinned: false, unregistered: false, chats });
const TREE: OrcaTree = {
  capturedAt: NOW,
  selected: null,
  projects: [
    { id: 'p1', name: 'Fire', lastActiveAt: NOW, workspaces: [
      ws('w1', 'Fire', [chat('claude_live', 'working', 1000), chat('opencode_test', 'done', 2 * H), chat('codex_idle', 'idle', 3 * H)]),
      ws('w2', 'docs', [chat('claude_docs', 'done', 4 * H), chat('codex_docs', 'done', 5 * H)]),
    ] },
  ],
};

/** The same tree as new objects throughout, as every live frame brings it (JSON), with a later clock. */
const fresh = (tree: OrcaTree, change?: (tree: OrcaTree) => void): OrcaTree => {
  const copy = JSON.parse(JSON.stringify(tree)) as OrcaTree;
  change?.(copy);
  return { ...copy, capturedAt: copy.capturedAt + 1000 };
};
const chatIn = (tree: OrcaTree, id: string) => {
  for (const project of tree.projects) for (const workspace of project.workspaces) {
    const found = workspace.chats.find((c) => c.sessionId === id);
    if (found) return found as { -readonly [K in keyof TreeChat]: TreeChat[K] };
  }
  throw new Error(id);
};

const lifecycle: ChatLifecycle = {
  requestClose() {}, reopen() {}, startIn() {}, openInOrca() {}, pending: new Set(),
} as unknown as ChatLifecycle;

function panel(tree: OrcaTree, selectedId: string | null = null, onSelect: (id: string) => void = () => {}) {
  return (
    <LifecycleContext.Provider value={lifecycle}>
      <OrcaPanel tree={tree} error={null} selectedId={selectedId} onSelect={onSelect} />
    </LifecycleContext.Provider>
  );
}

const drawnRows = () => take('ChatRowView').map((props) => (props.chat as TreeChat).sessionId).sort();

test('a new tree with nothing changed draws no row, and a new onSelect from the host draws none either', () => {
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => { renderer = TestRenderer.create(panel(TREE)); });
  assert.deepEqual(drawnRows(), ['claude_docs', 'claude_live', 'claude_live', 'codex_docs', 'codex_idle', 'opencode_test'],
    'first draw: every row once (the working chat in Now and in its workspace)');
  act(() => renderer.update(panel(fresh(TREE), null, () => {})));
  assert.deepEqual(drawnRows(), []);
  assert.equal(take('WorkspaceRow').length, 0, 'nor any workspace row');
});

test('each thing a row shows draws that row again, and only that row', () => {
  let renderer!: TestRenderer.ReactTestRenderer;
  let tree = TREE;
  act(() => { renderer = TestRenderer.create(panel(tree)); });
  take('ChatRowView');
  const rowOf = (id: string) => renderer.root.findAll((n) => n.type === 'button' && n.props['data-session-id'] === id)[0];
  const changes: [string, string, (chat: { -readonly [K in keyof TreeChat]: TreeChat[K] }) => void, () => void][] = [
    ['title', 'opencode_test', (c) => { c.title = 'Renamed'; }, () => assert.match(rowOf('opencode_test').props.title, /^Renamed/)],
    ['state', 'codex_idle', (c) => { c.state = 'blocked'; }, () => assert.ok(rowOf('codex_idle').findAll((n) => n.props.className === 'fm-dot' && n.props['data-s'] === 'blocked').length)],
    ['outcome', 'opencode_test', (c) => { c.outcome = 'failure'; }, () => assert.match(rowOf('opencode_test').props.title, /failed/)],
    ['unheard', 'claude_docs', (c) => { c.unheard = true; }, () => assert.ok(rowOf('claude_docs').findAll((n) => n.props.className === 'fm-unheard').length)],
    ['attention', 'codex_docs', (c) => { c.attention = { id: 'a1', kind: 'turnCompleted', at: NOW }; }, () => assert.ok(rowOf('codex_docs').findAll((n) => n.props.className === 'fm-unheard').length)],
    ['attention prompt', 'codex_docs', (c) => { c.attention = { id: 'a1', kind: 'turnCompleted', at: NOW, prompt: 'Look' }; }, () => assert.ok(rowOf('codex_docs').findAll((n) => n.props.className === 'fm-unheard' && /Look/.test(n.props.title)).length)],
    ['background', 'codex_idle', (c) => { c.state = 'working'; c.background = true; }, () => assert.ok(rowOf('codex_idle').findAll((n) => n.props.className === 'fm-dot' && n.props['data-background'] === '').length)],
    ['activity detail', 'codex_idle', (c) => { c.liveActivityDetail = 'Reading files'; }, () => assert.ok(rowOf('codex_idle').findAll((n) => n.props.className === 'fm-dot' && /Reading files/.test(n.props.title)).length)],
    ['age', 'claude_docs', (c) => { c.lastActiveAt = NOW - 2 * 60_000; }, () => assert.match(rowOf('claude_docs').props.title, /· 2m$/m)],
    ['selectable', 'codex_docs', (c) => { c.selectable = false; }, () => assert.equal(rowOf('codex_docs').props['aria-disabled'], 'true')],
    ['hidden in Orca', 'opencode_test', (c) => { c.hiddenInOrca = true; }, () => assert.ok(rowOf('opencode_test').findAll((n) => n.props['aria-label'] === 'hidden in Orca').length)],
    ['tab facts', 'opencode_test', (c) => { c.tab = { pinned: true } as TreeChat['tab']; }, () => {}],
    ['bot home', 'claude_docs', (c) => { (c as Record<string, unknown>).botHome = true; }, () => {}],
    ['a field nobody knew of yet', 'claude_docs', (c) => { (c as Record<string, unknown>).later = { nested: [1] }; }, () => {}],
  ];
  for (const [what, id, change, check] of changes) {
    tree = fresh(tree, (t) => change(chatIn(t, id)));
    act(() => renderer.update(panel(tree)));
    const drawn = drawnRows();
    // a chat that turned live also joins Now, so it may be drawn there as well; nothing else is drawn
    assert.ok(drawn.length >= 1 && drawn.every((row) => row === id), `${what}: drew ${drawn.join(', ') || 'nothing'}`);
    check();
  }
  // its place: the workspace's name is in the row's hover text
  tree = fresh(tree, (t) => { (t.projects[0].workspaces[1] as { name: string }).name = 'handbook'; });
  act(() => renderer.update(panel(tree)));
  assert.deepEqual(drawnRows(), ['claude_docs', 'codex_docs'], 'renaming a workspace draws its rows (their place), no other');
  assert.match(rowOf('claude_docs').props.title, /Fire › handbook/);
});

test('selection draws the row that was current and the one that is, no other', () => {
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => { renderer = TestRenderer.create(panel(TREE, 'opencode_test')); });
  take('ChatRowView');
  act(() => renderer.update(panel(fresh(TREE), 'codex_docs')));
  assert.deepEqual(drawnRows(), ['codex_docs', 'opencode_test']);
  const current = renderer.root.findAll((n) => n.type === 'button' && n.props['aria-current'] === 'true').map((n) => n.props['data-session-id']);
  assert.deepEqual(current, ['codex_docs']);
});

test('the pick the rows call is the host\'s latest one', () => {
  const picked: string[] = [];
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => { renderer = TestRenderer.create(panel(TREE, null, (id) => picked.push(`first:${id}`))); });
  act(() => renderer.update(panel(fresh(TREE), null, (id) => picked.push(`second:${id}`))));
  const row = renderer.root.findAll((n) => n.type === 'button' && n.props['data-session-id'] === 'codex_docs')[0];
  act(() => { row.props.onClick({ currentTarget: { blur() {} } }); });
  assert.deepEqual(picked, ['second:codex_docs']);
});

test('an unrelated chat\'s change draws neither another chat\'s row nor another workspace\'s row', () => {
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => { renderer = TestRenderer.create(panel(TREE)); });
  take('ChatRowView');
  act(() => renderer.update(panel(fresh(TREE, (t) => { chatIn(t, 'codex_docs').title = 'Other words'; }))));
  assert.deepEqual(drawnRows(), ['codex_docs']);
  assert.equal(take('WorkspaceRow').length, 0, 'a title is no workspace row\'s business');
  // a chat turning live changes its workspace row's nothing while it is open (its light is on the chat's row)…
  act(() => renderer.update(panel(fresh(TREE, (t) => { chatIn(t, 'codex_docs').state = 'working'; }))));
  assert.deepEqual(drawnRows(), ['codex_docs', 'codex_docs'], 'its row, and its new row in Now');
});

test('the comparator, field by field: any change of what a row shows makes it a different row', () => {
  const tree = fresh(TREE);
  const base = allChats(tree).find((c) => c.sessionId === 'opencode_test')!;
  const props = { chat: base, depth: 1, current: false, age: '2h', onSelect: () => {}, crew: null, liveParty: undefined, crewMembers: undefined, lines: null };
  const same = allChats(fresh(TREE)).find((c) => c.sessionId === 'opencode_test')!;
  assert.equal(sameRowChat(base, same), true, 'the same chat from a new tree');
  assert.equal(sameChatRow(props, { ...props, chat: same }), true);
  const chatFields: [string, Partial<PlacedChat>][] = [
    ['title', { title: 'x' }], ['agent', { agent: 'claude' }], ['state', { state: 'working' }], ['background', { background: true }],
    ['outcome', { outcome: 'failure' }], ['lastActiveAt', { lastActiveAt: 1 }], ['selectable', { selectable: false }],
    ['hiddenInOrca', { hiddenInOrca: true }], ['composerPrompts', { composerPrompts: true }], ['unheard', { unheard: true }],
    ['liveActivityDetail', { liveActivityDetail: 'x' }], ['attention', { attention: { id: 'a', kind: 'prompt', at: 1 } }],
    ['continues', { continues: 'x' }], ['tab', { tab: { pinned: true } as TreeChat['tab'] }], ['inHiddenFold', { inHiddenFold: true }],
    ['project name', { project: { ...base.project, name: 'Elsewhere' } }], ['workspace name', { workspace: { ...base.workspace, name: 'x' } }],
    ['parents', { parents: [{ ...base.workspace, name: 'parent' }] }],
  ];
  for (const [name, change] of chatFields) {
    assert.equal(sameChatRow(props, { ...props, chat: { ...base, ...change } }), false, name);
  }
  const attentionChanged = { ...base, attention: { id: 'a', kind: 'prompt' as const, at: 1 } };
  assert.equal(sameRowChat(attentionChanged, { ...attentionChanged, attention: { ...attentionChanged.attention, prompt: 'p' } }), false, 'attention.prompt');
  const rowFields: [string, Partial<typeof props>][] = [
    ['depth', { depth: 2 }], ['current', { current: true }], ['age', { age: 'now' }], ['onSelect', { onSelect: () => {} }],
    ['crew line', { crew: { line: 'Works for X', role: 'worker' } as never }], ['liveParty', { liveParty: {} as never }],
    ['crewMembers', { crewMembers: [] as never }], ['lines', { lines: { rails: [], branch: 'last', lead: false } as never }],
  ];
  for (const [name, change] of rowFields) assert.equal(sameChatRow(props, { ...props, ...change }), false, name);
  const crewed = { ...props, crew: { line: 'Works for X', role: 'worker' }, lines: { rails: [0], branch: 'mid' as const, lead: true } };
  assert.equal(sameChatRow(crewed, { ...crewed, crew: { ...crewed.crew }, lines: { ...crewed.lines, rails: [0] } }), true, 'the same crew and lines as new objects');
  assert.equal(sameChatRow(crewed, { ...crewed, crew: { ...crewed.crew, role: 'coordinator' } }), false, 'crew role');
  assert.equal(sameChatRow(crewed, { ...crewed, lines: { ...crewed.lines, rails: [1] } }), false, 'crew rails');
});
