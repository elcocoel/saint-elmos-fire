import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { allHelperChats, type OrcaTree, type TreeWorkspace } from '../src/orca-tree';
import { scopedTree, scopedTrees, setTreeScope, treeScope, underFolder, workspaceFolder } from '../src/tree-scope';
import { scopedSnapshot, type ProjectionSnapshot } from '../src/companion-projection';

const chat = (sessionId: string, extra: Record<string, unknown> = {}) => ({
  sessionId, title: sessionId, agent: 'claude', state: 'idle' as const, background: false, outcome: null,
  lastActiveAt: 1, selectable: true, ...extra,
});
const workspace = (id: string, chats: ReturnType<typeof chat>[], extra: Partial<TreeWorkspace> = {}): TreeWorkspace => ({
  id, name: id, status: null, lastActivityAt: null, unread: false, pinned: false, unregistered: false, chats, ...extra,
});

// Orca's tree: a coding repo, the desk registered as a project (no chat yet), and a desk subfolder workspace nested
// under a coding one.
const orca: OrcaTree = {
  capturedAt: 1, selected: 'code-1',
  sidebar: { activeWorkspace: 'repo::/work/app', preferences: {}, statuses: [] },
  projects: [
    { id: 'app', name: 'app', lastActiveAt: 2, workspaces: [
      workspace('repo::/work/app', [chat('code-1')], { path: '/work/app', children: [
        workspace('desk::/home/u/.desk/notes', [chat('desk-nested')], { path: '/home/u/.desk/notes' }),
      ] }),
    ] },
    { id: 'desk', name: 'desk', lastActiveAt: 1, workspaces: [workspace('desk::/home/u/.desk', [], { path: '/home/u/.desk' })] },
    { id: 'near', name: 'near', lastActiveAt: 1, workspaces: [workspace('near::/home/u/.desk-old', [chat('near-1')], { path: '/home/u/.desk-old' })] },
  ],
};
// Another app's tree: its workspaces named by folder in their id, a chat carrying its own folder, and a start.
const codex: OrcaTree = {
  capturedAt: 1, selected: null,
  start: { worktreeId: 'codex~/home/u/Fire', name: 'Fire', path: '/home/u/Fire' },
  projects: [
    { id: 'codex~/work/app', name: 'app', lastActiveAt: 1, workspaces: [workspace('codex~/work/app', [chat('codex~a')])] },
    { id: 'codex~/home/u/.desk', name: '.desk', lastActiveAt: 1, workspaces: [
      workspace('codex~/home/u/.desk', [chat('codex~b')], { hidden: [chat('codex~hidden')] }),
    ] },
    { id: 'hermes~p', name: 'profiles', lastActiveAt: 1, workspaces: [
      workspace('hermes~group/p', [chat('hermes~in', { folder: '/home/u/.desk' }), chat('hermes~out', { folder: '/work/app' })]),
    ] },
  ],
};

afterEach(() => setTreeScope(null));

const ids = (tree: OrcaTree) => tree.projects.flatMap((p) => p.workspaces.flatMap(function walk(w): string[] {
  return [w.id, ...w.chats.map((c) => c.sessionId), ...(w.hidden ?? []).map((c) => c.sessionId), ...(w.children ?? []).flatMap(walk)];
}));

test('no scope: every tree is the engine\'s own object (Fire\'s window)', () => {
  assert.equal(treeScope(), null);
  assert.equal(scopedTree(orca, 'orca'), orca);
  const trees = { orca, codex };
  assert.equal(scopedTrees(trees), trees);
  const snapshot = { type: 'snapshot', revision: 1, trees, errors: {}, crew: {}, liveCrew: {}, orcaLive: true } as ProjectionSnapshot;
  assert.equal(scopedSnapshot(snapshot), snapshot);
});

test('a folder scope keeps only the chats that run in the folder or under it, from every app', () => {
  setTreeScope({ folder: '/home/u/.desk/' });
  const mine = scopedTree(orca, 'orca');
  assert.deepEqual(ids(mine).sort(), ['desk-nested', 'desk::/home/u/.desk', 'desk::/home/u/.desk/notes'].sort());
  assert.equal(mine.selected, null, 'a coding chat is not the selected one here');
  assert.equal(mine.sidebar?.activeWorkspace, null);
  assert.deepEqual(mine.start, { worktreeId: 'desk::/home/u/.desk', name: 'desk::/home/u/.desk', path: '/home/u/.desk' });
  const theirs = scopedTree(codex, 'codex');
  assert.deepEqual(ids(theirs).sort(), ['codex~/home/u/.desk', 'codex~b', 'codex~hidden', 'hermes~group/p', 'hermes~in'].sort());
  assert.deepEqual(theirs.start, { worktreeId: 'codex~/home/u/.desk', name: '.desk', path: '/home/u/.desk' }, 'a new chat starts in the folder');
  assert.equal(scopedTree(orca, 'orca'), mine, 'the same object while nothing changed');
});

test('an app\'s helpers are in no list, are scoped like its chats, and can still be found by id', () => {
  const helping: OrcaTree = { ...codex, helpers: codex.projects.map((p) => ({ ...p, workspaces: p.workspaces.map((w) => ({
    ...w, hidden: [], chats: w.chats.map((c) => ({ ...c, sessionId: `${c.sessionId}-helper` })) })) })) };
  assert.ok(!ids(helping).some((id) => id.endsWith('-helper')));
  assert.deepEqual(allHelperChats(helping).map((c) => c.sessionId), ['codex~a-helper', 'codex~b-helper', 'hermes~in-helper', 'hermes~out-helper']);
  assert.deepEqual(allHelperChats(codex), []);
  setTreeScope({ folder: '/home/u/.desk' });
  assert.deepEqual(allHelperChats(scopedTree(helping, 'codex')).map((c) => c.sessionId), ['codex~b-helper', 'hermes~in-helper']);
});

test('while the door reads its folder, no chat shows', () => {
  setTreeScope({ folder: null });
  assert.deepEqual(scopedTree(orca, 'orca').projects, []);
  assert.equal(scopedTree(codex, 'codex').start, codex.start);
});

test('Orca with no workspace for the folder starts in its Add a project step, at the folder', () => {
  setTreeScope({ folder: '/home/u/elsewhere' });
  assert.deepEqual(scopedTree(orca, 'orca').start, { worktreeId: '', name: 'elsewhere', path: '/home/u/elsewhere' });
});

test('folders compare by whole names, on either separator', () => {
  assert.ok(underFolder('/a/desk', '/a/desk'));
  assert.ok(underFolder('/a/desk/x', '/a/desk'));
  assert.ok(!underFolder('/a/desk-old', '/a/desk'));
  assert.ok(underFolder('D:\\work\\desk\\x', 'D:/work/desk'));
  assert.equal(workspaceFolder(workspace('gemini~/w/x', [])), '/w/x');
  assert.equal(workspaceFolder(workspace('hermes~group/p', [])), null);
});
