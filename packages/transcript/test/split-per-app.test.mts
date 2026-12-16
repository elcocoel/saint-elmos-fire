// Per-app memory: the UI remembers the chats that were open or closed when switching from one app on the rail to
// another. Fire's split panes keep one snapshot per app on the rail, as Orca keeps one per
// worktree (session.tabs.listAll: tabGroups with tabOrder and activeTabId, the layout, the active group): switching
// apps saves the one and restores the other exactly, per browser, across reloads. Orca's snapshot keeps today's key.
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

// A layout this browser kept for Orca before per-app memory: it is Orca's snapshot still.
saved.set('fire.split-layout', JSON.stringify({
  groups: { g1: { id: 'g1', activeTabId: 'claude_a', tabOrder: ['claude_a', 'codex_b'], recentTabIds: ['codex_b', 'claude_a'] } },
  layout: { type: 'leaf', groupId: 'g1' },
  focusedGroupId: 'g1',
}));

const { useSplitStore, splitKey } = await import('../src/orca/store/split-store.ts');
const { pickHome, ORCA_HOME } = await import('@elmo/orca-client/homes.ts');
const { connectedTab } = await import('../src/orca/store/split-model.ts');

const tabs = () => Object.values(useSplitStore.getState().groups).flatMap((g) => g.tabOrder);

test("Orca's layout from before is Orca's snapshot", () => {
  assert.equal(splitKey(ORCA_HOME), 'fire.split-layout');
  assert.deepEqual(tabs(), ['claude_a', 'codex_b']);
  assert.equal(connectedTab(useSplitStore.getState()), 'claude_a');
});

test('switching apps restores each one exactly: its tabs, their order, the focused pane and tab', () => {
  pickHome('codex');
  assert.deepEqual(tabs(), [], 'an app seen for the first time starts with no panes');
  useSplitStore.getState().openChat('codex~one');
  useSplitStore.getState().openChat('codex~two');
  const twoPanes = useSplitStore.getState();
  useSplitStore.getState().dropTab({ kind: 'tab', groupId: twoPanes.focusedGroupId, unifiedTabId: 'codex~two', label: 'two' },
    { groupId: twoPanes.focusedGroupId!, zone: 'right' });
  useSplitStore.getState().activateTab(Object.values(useSplitStore.getState().groups).find((g) => g.tabOrder.includes('codex~one'))!.id, 'codex~one');
  const codexBefore = JSON.stringify(useSplitStore.getState().layout);
  assert.equal(connectedTab(useSplitStore.getState()), 'codex~one');

  pickHome(ORCA_HOME);
  assert.deepEqual(tabs(), ['claude_a', 'codex_b']);
  assert.equal(connectedTab(useSplitStore.getState()), 'claude_a', "the voice follows Orca's focused chat again");

  pickHome('codex');
  assert.deepEqual(tabs().sort(), ['codex~one', 'codex~two']);
  assert.equal(JSON.stringify(useSplitStore.getState().layout), codexBefore, 'the same split, the same ratios');
  assert.equal(connectedTab(useSplitStore.getState()), 'codex~one', 'the focused pane and tab come back');
});

test('each app is kept under its own key, so a reload finds it', () => {
  assert.equal(splitKey('codex'), 'fire.split-layout.codex');
  const kept = JSON.parse(saved.get('fire.split-layout.codex')!);
  assert.deepEqual(Object.values(kept.groups as Record<string, { tabOrder: string[] }>).flatMap((g) => g.tabOrder).sort(), ['codex~one', 'codex~two']);
  const orca = JSON.parse(saved.get('fire.split-layout')!);
  assert.deepEqual(Object.values(orca.groups as Record<string, { tabOrder: string[] }>).flatMap((g) => g.tabOrder), ['claude_a', 'codex_b']);
});

test("a chat that's gone since is dropped quietly when that app's tree prunes", () => {
  useSplitStore.getState().prune(new Set(['codex~one']));
  assert.deepEqual(tabs(), ['codex~one']);
  pickHome(ORCA_HOME);
});
