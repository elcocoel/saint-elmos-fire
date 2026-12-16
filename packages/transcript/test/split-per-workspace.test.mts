// Orca's model in Fire's panes: Orca keeps each workspace's tabs, tab groups and layout apart (tabs-slice-contract.ts
// :30-35) and shows only the selected workspace's (TerminalSplitWorkspaceSurfaces.tsx:55). Selecting a workspace shows
// its own layout; opening a chat shows its workspace first, then the chat (use-worktree-agent-activation.ts:31-66);
// a chat of another workspace never joins this one's panes.
import test from 'node:test';
import assert from 'node:assert/strict';

const saved = new Map<string, string>();
const scope = globalThis as Record<string, unknown>;
scope.window = {
  localStorage: {
    getItem: (key: string) => saved.get(key) ?? null,
    setItem: (key: string, value: string) => void saved.set(key, value),
    removeItem: (key: string) => void saved.delete(key),
  },
};

// The layout this browser kept before Orca's model: chats of two workspaces in one pane.
saved.set('fire.split-layout', JSON.stringify({
  groups: { g1: { id: 'g1', activeTabId: 'b1', tabOrder: ['a1', 'b1', 'a2'], recentTabIds: ['a1', 'a2', 'b1'] } },
  layout: { type: 'leaf', groupId: 'g1' },
  focusedGroupId: 'g1',
}));

const { useSplitStore, setWorkspaceLookup, splitKey } = await import('../src/orca/store/split-store.ts');
const { ORCA_HOME } = await import('@elmo/orca-client/homes.ts');
const { connectedTab } = await import('../src/orca/store/split-model.ts');

const OWNER: Record<string, string> = { a1: 'repo::A', a2: 'repo::A', a3: 'repo::A', b1: 'repo::B', b2: 'repo::B' };
setWorkspaceLookup((tab) => OWNER[tab] ?? null);

const store = () => useSplitStore.getState();
const tabs = () => Object.values(store().groups).flatMap((g) => g.tabOrder);

test('a workspace seen for the first time keeps only its own tabs from the layout kept before', () => {
  assert.equal(store().workspace, null);
  store().showWorkspace('repo::A');
  assert.equal(store().workspace, 'repo::A');
  assert.deepEqual(tabs(), ['a1', 'a2']);
  assert.ok(saved.has(splitKey(ORCA_HOME, 'repo::A')), 'kept under its own key');
});

test("opening a chat of another workspace shows that workspace, with the chat, and none of this one's", () => {
  store().openChat('b1');
  assert.equal(store().workspace, 'repo::B');
  assert.deepEqual(tabs(), ['b1']);
  assert.equal(connectedTab(store()), 'b1');
  store().openChat('b2');
  assert.deepEqual(tabs(), ['b1', 'b2'], "a new chat of the same workspace joins its focused pane");
});

test("selecting a workspace again brings back its own layout exactly", () => {
  const b = JSON.stringify({ groups: store().groups, layout: store().layout, focusedGroupId: store().focusedGroupId });
  store().showWorkspace('repo::A');
  assert.deepEqual(tabs(), ['a1', 'a2']);
  store().openChat('a3');
  assert.deepEqual(tabs(), ['a1', 'a2', 'a3']);
  assert.equal(store().workspace, 'repo::A', 'a chat of the shown workspace opens in place');
  store().showWorkspace('repo::B');
  assert.equal(JSON.stringify({ groups: store().groups, layout: store().layout, focusedGroupId: store().focusedGroupId }), b);
});

test('a chat whose workspace is not known opens where the panes are', () => {
  store().openChat('elsewhere');
  assert.equal(store().workspace, 'repo::B');
  assert.ok(tabs().includes('elsewhere'));
});

test('the workspace shown and each layout last across a reload', () => {
  assert.equal(saved.get('fire.split-layout.workspace'), 'repo::B');
  const kept = JSON.parse(saved.get(splitKey(ORCA_HOME, 'repo::A'))!);
  assert.deepEqual(Object.values(kept.groups as Record<string, { tabOrder: string[] }>).flatMap((g) => g.tabOrder), ['a1', 'a2', 'a3']);
  const before = JSON.parse(saved.get('fire.split-layout')!);
  assert.deepEqual(Object.values(before.groups as Record<string, { tabOrder: string[] }>).flatMap((g) => g.tabOrder),
    ['a1', 'b1', 'a2'], 'the layout kept before stays as it was');
});
