// The coordinator relationship in the side panel: where the door provides the crew (Orca's
// own orchestration records first, the user's words last), a coordinator's workers in the same workspace sit right under
// it, one step further in, and each such row's title says the relationship and who says so. Without a crew, nothing moves.
import assert from 'node:assert/strict';
import test from 'node:test';

import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

import { OrcaPanel } from '../src/OrcaPanel.tsx';
import { CrewContext, type Crew } from '@elmo/orca-client/crew.ts';
import type { OrcaTree, TreeChat } from '@elmo/orca-client/orca-tree.ts';

const NOW = 1794785437832;
const chat = (sessionId: string, ago: number): TreeChat => ({
  sessionId, title: `Title ${sessionId}`, agent: sessionId.split('_')[0], state: 'done', background: false, outcome: 'success',
  lastActiveAt: NOW - ago, selectable: true,
});
// Newest first in the list: a worker, an unrelated chat, the coordinator, a second worker.
const TREE: OrcaTree = {
  capturedAt: NOW,
  selected: null,
  projects: [{ id: 'p1', name: 'fire', lastActiveAt: NOW, workspaces: [{
    id: 'w1', name: 'main', status: null, lastActivityAt: null, unread: false, pinned: false, unregistered: false,
    chats: [chat('codex_w1', 1000), chat('claude_other', 2000), chat('claude_lead', 3000), chat('codex_w2', 4000)],
  }] }],
};
const row = (id: string, role: 'manager' | 'worker', source: 'home' | 'user', task?: string) => ({
  partyKey: `orca_session_id:${id}`, role, label: `Title ${id}`, agentKind: id.split('_')[0], status: 'done',
  openTarget: { kind: 'chat' as const, sessionId: id }, source, ...(task ? { task: { title: task, state: 'completed' } } : {}),
});
const snap = (role: 'manager' | 'worker', managedBy: ReturnType<typeof row>[], managing: ReturnType<typeof row>[]) => ({
  status: 'ok' as const, role, sections: { managedBy, managing, talkingWith: [] },
});
// Orca's crew shape: the coordinator manages two workers; one edge is Orca's record, one the user named.
const CREW: Crew = {
  claude_lead: snap('manager', [], [row('codex_w1', 'worker', 'home', 'Build the rows'), row('codex_w2', 'worker', 'user')]),
  codex_w1: snap('worker', [row('claude_lead', 'manager', 'home', 'Build the rows')], []),
  codex_w2: snap('worker', [row('claude_lead', 'manager', 'user')], []),
};

function rows(crew: Crew | null, tree: OrcaTree = TREE) {
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => {
    renderer = TestRenderer.create(
      <CrewContext.Provider value={crew}>
        <OrcaPanel tree={tree} error={null} selectedId={null} onSelect={() => {}} />
      </CrewContext.Provider>,
    );
  });
  // The workspace's own rows (Now lists nothing: every chat is done).
  return renderer.root.findAll((n) => n.type === 'button' && typeof n.props['data-session-id'] === 'string')
    .map((n) => ({ id: String(n.props['data-session-id']), depth: Number(n.props['data-depth']), crew: n.props['data-crew'] as string | undefined, title: String(n.props.title) }));
}

test('workers sit right under their coordinator, one step in, in their own order', () => {
  const list = rows(CREW);
  assert.deepEqual(list.map((r) => r.id), ['claude_other', 'claude_lead', 'codex_w1', 'codex_w2']);
  const lead = list.find((r) => r.id === 'claude_lead')!;
  assert.equal(list.find((r) => r.id === 'codex_w1')!.depth, lead.depth + 1);
  assert.equal(list.find((r) => r.id === 'codex_w2')!.depth, lead.depth + 1);
  assert.equal(list.find((r) => r.id === 'claude_other')!.depth, lead.depth);
});

test('each row says the relationship and who says so', () => {
  const list = rows(CREW);
  const of = (id: string) => list.find((r) => r.id === id)!;
  assert.equal(of('claude_lead').crew, 'manager');
  assert.match(of('claude_lead').title, /Coordinator · 2 workers · from Orca/);
  assert.match(of('codex_w1').title, /Works for Title claude_lead · Build the rows · from Orca/);
  assert.match(of('codex_w2').title, /Works for Title claude_lead · named by you/);
  assert.equal(of('claude_other').crew, undefined);
});

test('without a crew the panel is as it was', () => {
  const list = rows(null);
  assert.deepEqual(list.map((r) => r.id), ['codex_w1', 'claude_other', 'claude_lead', 'codex_w2']);
  assert.ok(list.every((r) => r.depth === list[0]!.depth && r.crew === undefined));
});

const WORKING: OrcaTree = {
  ...TREE,
  projects: [{ ...TREE.projects[0]!, workspaces: [{ ...TREE.projects[0]!.workspaces[0]!, chats: TREE.projects[0]!.workspaces[0]!.chats.map((c) =>
    c.sessionId === 'claude_lead' ? { ...c, state: 'working' as const }
      : c.sessionId === 'codex_w1' ? { ...c, state: 'working' as const }
        : c.sessionId === 'codex_w2' ? { ...c, state: 'waiting' as const } : c) }] }],
};
function panel(tree: OrcaTree) {
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => {
    renderer = TestRenderer.create(
      <CrewContext.Provider value={CREW}>
        <OrcaPanel tree={tree} error={null} selectedId={null} onSelect={() => {}} />
      </CrewContext.Provider>,
    );
  });
  return renderer;
}
const lines = (row: TestRenderer.ReactTestInstance) => row.findAll((n) => typeof n.props.className === 'string' && /^fm-crew-(rail|branch|stub)$/.test(n.props.className))
  .map((n) => `${n.props.className.slice('fm-crew-'.length)}${n.props['data-last'] === '' ? ':last' : ''}@${n.props.style['--fm-crew-at']}`);

test("ship round: a coordinator's row has no worker count and one light, its own; its title reads in full", () => {
  const renderer = panel(WORKING);
  for (const lead of renderer.root.findAll((n) => n.type === 'button' && n.props['data-session-id'] === 'claude_lead')) {
    assert.equal(lead.findAll((n) => n.props.className === 'fm-crew-trail').length, 0);
    assert.deepEqual(lead.findAll((n) => n.props.className === 'fm-dot').map((n) => n.props['data-s']), ['working']);
  }
  act(() => renderer.unmount());
});

test('ship round: the workers hang from their coordinator\'s logo on tree lines (a stub under it, ├ then └)', () => {
  const renderer = panel(TREE);
  const row = (id: string) => renderer.root.find((n) => n.type === 'button' && n.props['data-session-id'] === id);
  const lead = row('claude_lead');
  const depth = Number(lead.props['data-depth']);
  assert.deepEqual(lines(lead), [`stub@${depth}`]);
  assert.deepEqual(lines(row('codex_w1')), [`rail@${depth}`, `branch@${depth}`]);
  assert.deepEqual(lines(row('codex_w2')), [`branch:last@${depth}`]);
  assert.deepEqual(lines(row('claude_other')), [], 'a chat outside the crew carries no lines');
  act(() => renderer.unmount());
});

test('ship round: in Now the crew sits where its most urgent member would, its workers under the coordinator', () => {
  const renderer = panel(WORKING);
  const now = renderer.root.find((n) => n.props.id === 'fm-section-now');
  const rows = now.findAll((n) => n.type === 'button' && typeof n.props['data-session-id'] === 'string')
    .map((n) => `${n.props['data-session-id']}@${n.props['data-depth']}`);
  // the waiting worker needs you, so its crew leads Now; inside it, the coordinator, then its workers in Now's order
  assert.deepEqual(rows, ['claude_lead@0', 'codex_w2@1', 'codex_w1@1']);
  act(() => renderer.unmount());
});

test("an app's helper sits under its chat, one step in, with a crew or without", () => {
  const under = (of: string, ...chats: TreeChat[]): OrcaTree => ({ ...TREE, projects: [{ ...TREE.projects[0], workspaces: [{
    ...TREE.projects[0].workspaces[0], chats: [{ ...chat('codex_tests', 500), under: of }, ...chats] }] }] });
  for (const crew of [null, {}]) {
    const list = rows(crew, under('claude_lead', chat('claude_other', 2000), chat('claude_lead', 3000)));
    assert.deepEqual(list.map((r) => r.id), ['claude_other', 'claude_lead', 'codex_tests']);
    assert.equal(list[2].depth, list[1].depth + 1);
    assert.deepEqual(rows(crew, under('gone', chat('claude_other', 2000))).map((r) => r.id), ['claude_other']);
  }
});
