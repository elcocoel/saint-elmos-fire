// A chat of another workspace put beside a pane, by hand (dragged from the rows onto a pane's edge) or by an agent
// (panes.split drops it the same way, FireSurface.tsx): it opens in a group of its own on that side of the pane's group,
// focused on that chat, and every group on screen keeps what it showed. A chat of the same workspace still splits the
// pane, as before.
import test from 'node:test';
import assert from 'node:assert/strict';

const saved = new Map<string, string>();
(globalThis as Record<string, unknown>).window = {
  localStorage: {
    getItem: (key: string) => saved.get(key) ?? null,
    setItem: (key: string, value: string) => void saved.set(key, value),
    removeItem: (key: string) => void saved.delete(key),
  },
};

const { useSplitStore, setWorkspaceLookup, setClaimLookup, layoutOfGroup } = await import('../src/orca/store/split-store.ts');
const { connectedTab, leafIds } = await import('../src/orca/store/split-model.ts');
const { MAIN_GROUP, groupKeys, workspaceIn } = await import('../src/orca/store/window-groups.ts');

// A bot's group (its home and a chat beside it), a workspace beside it, and a third workspace not on screen.
const HOME = 'folder:home';
const OWNER: Record<string, string> = { home: HOME, film: HOME, shop: HOME, m1: 'M', score: 'S', score2: 'S' };
setWorkspaceLookup((tab) => OWNER[tab] ?? null);
setClaimLookup((id) => (id === HOME ? { kind: 'bot', botId: 'meta', homeWorkspaceKey: HOME } : { kind: 'workspace', workspaceKey: id }));

const s = () => useSplitStore.getState();
const tabsOf = (key: string) => {
  const layout = layoutOfGroup(s(), key);
  return layout ? leafIds(layout.layout).map((pane) => layout.groups[pane]!.tabOrder) : [];
};
/** The groups left to right, each as its workspace. */
const row = () => groupKeys(s().windowGroups).map((key) => workspaceIn(s().windowGroups, key));
const drop = (tab: string, pane: string, zone: 'right' | 'left' | 'down' | 'up' | 'center') =>
  s().dropTab({ kind: 'tab', groupId: null, unifiedTabId: tab, label: tab, agent: 'codex' } as never, { groupId: pane, zone });

test('the window as it was: a bot group of two panes, a workspace group beside it', () => {
  s().openBot({ bot: 'meta', home: 'home', open: ['home', 'film'] });
  drop('shop', s().focusedGroupId!, 'right');
  assert.deepEqual(tabsOf(MAIN_GROUP).length, 2, 'a chat of the same workspace splits the pane, as before');
  s().openBeside({ kind: 'workspace', workspaceKey: 'M' });
  s().openChat('m1');
  assert.deepEqual(row(), [HOME, 'M']);
});

test("a chat of another workspace dropped on a pane's right edge opens in a group beside that pane's group, the rest as it was", () => {
  s().focusGroup(MAIN_GROUP);
  const botPanes = tabsOf(MAIN_GROUP);
  const mPanes = tabsOf('w2');
  const pane = leafIds(s().layout)[1]!;
  drop('score', pane, 'right');
  assert.deepEqual(row(), [HOME, 'S', 'M'], "beside the bot's group, not at the far end and not in place of a group");
  const opened = s().windowGroups.focused;
  assert.equal(workspaceIn(s().windowGroups, opened), 'S');
  assert.deepEqual(tabsOf(opened), [['score']], 'its group holds that chat');
  assert.equal(connectedTab(s()), 'score', 'focused on the chat asked for');
  assert.deepEqual(tabsOf(MAIN_GROUP), botPanes, "the bot's group keeps its panes");
  assert.deepEqual(tabsOf('w2'), mPanes, 'the other group keeps its panes');
});

test('another chat of that workspace dropped beside a pane joins the group already showing it; no group is added', () => {
  s().focusGroup(MAIN_GROUP);
  drop('score2', leafIds(s().layout)[0]!, 'left');
  assert.deepEqual(row(), [HOME, 'S', 'M']);
  assert.equal(workspaceIn(s().windowGroups, s().windowGroups.focused), 'S');
  assert.equal(connectedTab(s()), 'score2');
});

test("dropped on a pane's left edge: the new group goes on that group's left", () => {
  s().moveBack(groupKeys(s().windowGroups).find((key) => workspaceIn(s().windowGroups, key) === 'S')!);
  s().focusGroup(MAIN_GROUP);
  drop('score', leafIds(s().layout)[0]!, 'left');
  assert.deepEqual(row(), ['S', HOME, 'M']);
  assert.equal(connectedTab(s()), 'score');
});
