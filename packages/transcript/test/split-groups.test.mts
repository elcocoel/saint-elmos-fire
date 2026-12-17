// Workspace groups in the split store: each group shows its own workspace's layout (one per workspace, as before), the
// focused group's is the panes' (voice and typing follow it), a press in another group's chat makes that group the
// focused one, and the groups with their layouts come back after a restart.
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

const { useSplitStore, setWorkspaceLookup, setClaimLookup, layoutOfGroup } = await import('../src/orca/store/split-store.ts');
const { connectedTab } = await import('../src/orca/store/split-model.ts');
const { MAIN_GROUP, groupKeys } = await import('../src/orca/store/window-groups.ts');

const OWNER: Record<string, string> = { a1: 'A', a2: 'A', m1: 'M', m2: 'M', home: 'H', side: 'H' };
setWorkspaceLookup((tab) => OWNER[tab] ?? null);
setClaimLookup((id) => (id === 'H' ? { kind: 'bot', botId: 'bot-1', homeWorkspaceKey: 'folder:H' } : { kind: 'workspace', workspaceKey: id }));

const store = () => useSplitStore.getState();
const tabsOf = (key: string) => Object.values(layoutOfGroup(store(), key)?.groups ?? {}).flatMap((g) => g.tabOrder);

test('with one group the panes are as before: a chat opens its workspace in place', () => {
  store().openChat('a1');
  store().openChat('a2');
  assert.deepEqual(groupKeys(store().windowGroups), [MAIN_GROUP]);
  assert.deepEqual(tabsOf(MAIN_GROUP), ['a1', 'a2']);
  assert.equal(store().workspace, 'A');
});

test('Open Beside: another workspace in a group on the right, focused, its layout its own', () => {
  store().openBeside({ kind: 'workspace', workspaceKey: 'M' });
  assert.deepEqual(groupKeys(store().windowGroups), [MAIN_GROUP, 'w2']);
  assert.equal(store().workspace, 'M');
  store().openChat('m1');
  assert.deepEqual(tabsOf('w2'), ['m1']);
  assert.deepEqual(tabsOf(MAIN_GROUP), ['a1', 'a2'], 'the main group keeps its panes');
  assert.equal(connectedTab(store()), 'm1', 'the voice follows the focused group');
});

test("a bot opens as a group of its own, beside the others", () => {
  store().openBeside({ kind: 'bot', botId: 'bot-1', homeWorkspaceKey: 'folder:H' });
  store().openBot({ bot: 'bot-1', home: 'home', open: ['home', 'side'] });
  assert.deepEqual(groupKeys(store().windowGroups), [MAIN_GROUP, 'w2', 'w3']);
  assert.deepEqual(tabsOf('w3'), ['home', 'side']);
  assert.equal(connectedTab(store()), 'home');
  assert.deepEqual(tabsOf(MAIN_GROUP), ['a1', 'a2']);
  assert.deepEqual(tabsOf('w2'), ['m1']);
});

test("a chat of a workspace in a group focuses that group and the chat in it", () => {
  store().openChat('a1');
  assert.equal(store().windowGroups.focused, MAIN_GROUP);
  assert.equal(connectedTab(store()), 'a1');
  assert.deepEqual(groupKeys(store().windowGroups), [MAIN_GROUP, 'w2', 'w3']);
});

test("a press on another group's chat tab makes it the focused group; a file there opens without moving focus", () => {
  const pane = Object.keys(layoutOfGroup(store(), 'w2')!.groups)[0]!;
  store().openFileInPane('file:m1:/notes.md', pane);
  assert.equal(store().windowGroups.focused, MAIN_GROUP, 'a file never takes focus');
  assert.ok(tabsOf('w2').includes('file:m1:/notes.md'));
  store().activateTab(pane, 'm1');
  assert.equal(store().windowGroups.focused, 'w2');
  assert.equal(connectedTab(store()), 'm1');
});

test("a tab never moves to another group's panes", () => {
  const mainPane = Object.keys(layoutOfGroup(store(), MAIN_GROUP)!.groups)[0]!;
  store().dropTab({ kind: 'tab', groupId: 'x', unifiedTabId: 'm1', label: '', agent: '' } as never, { groupId: mainPane, zone: 'center' });
  assert.deepEqual(tabsOf(MAIN_GROUP), ['a1', 'a2']);
  assert.ok(tabsOf('w2').includes('m1'));
});

test("closing a tab in another group closes it there; the prune reaches every group", () => {
  store().closeTab('a2');
  assert.deepEqual(tabsOf(MAIN_GROUP), ['a1']);
  store().prune(new Set(['a1', 'm1', 'home', 'side']));
  assert.deepEqual(tabsOf('w2'), ['m1', 'file:m1:/notes.md']);
});

test('the groups and each layout come back after a restart, the focused one focused', async () => {
  const before = { groups: store().windowGroups, w3: tabsOf('w3'), main: tabsOf(MAIN_GROUP) };
  const fresh = await import(`../src/orca/store/split-store.ts?restart=${Date.now()}`);
  const again = fresh.useSplitStore.getState();
  assert.deepEqual(again.windowGroups, JSON.parse(JSON.stringify(before.groups)));
  assert.equal(again.workspace, 'M');
  assert.deepEqual(Object.values(fresh.layoutOfGroup(again, 'w3')!.groups).flatMap((g: { tabOrder: string[] }) => g.tabOrder), before.w3);
  assert.deepEqual(Object.values(fresh.layoutOfGroup(again, MAIN_GROUP)!.groups).flatMap((g: { tabOrder: string[] }) => g.tabOrder), before.main);
});

test("Move Back closes a group; a workspace that is gone closes its group", () => {
  store().moveBack('w3');
  assert.deepEqual(groupKeys(store().windowGroups), [MAIN_GROUP, 'w2']);
  store().keepWorkspaces((id) => id !== 'M');
  assert.deepEqual(groupKeys(store().windowGroups), [MAIN_GROUP]);
  assert.equal(store().workspace, 'A');
  assert.deepEqual(tabsOf(MAIN_GROUP), ['a1']);
});

test("a window restored on a bot's home from a build before groups shows the bot's group once the tree is read", async () => {
  saved.delete('fire.split-layout.groups');
  saved.set('fire.split-layout.workspace', 'folder:H');
  const fresh = await import(`../src/orca/store/split-store.ts?shown-only=${Date.now()}`);
  const before = fresh.useSplitStore.getState();
  assert.deepEqual(before.windowGroups.main, { kind: 'workspace', workspaceKey: 'folder:H' });
  const tabs = Object.values(fresh.layoutOfGroup(before, MAIN_GROUP)!.groups).flatMap((g: { tabOrder: string[] }) => g.tabOrder);
  fresh.setClaimLookup((id: string) => (id === 'folder:H' ? { kind: 'bot', botId: 'bot-1', homeWorkspaceKey: 'folder:H' }
    : { kind: 'workspace', workspaceKey: id }));
  fresh.useSplitStore.getState().reclaimBots();
  const after = fresh.useSplitStore.getState();
  assert.deepEqual(after.windowGroups.main, { kind: 'bot', botId: 'bot-1', homeWorkspaceKey: 'folder:H' });
  assert.equal(after.workspace, 'folder:H');
  assert.deepEqual(Object.values(fresh.layoutOfGroup(after, MAIN_GROUP)!.groups).flatMap((g: { tabOrder: string[] }) => g.tabOrder), tabs);
});

// A window kept by an older version: a floor kept before groups, restored whole into the bot's group, so
// three panes of three workspaces sat under the bot's one name. Once the tree is read each moves to its own group.
const HIS = {
  groups: {
    p1: { id: 'p1', activeTabId: 'home', tabOrder: ['home', 'side'], recentTabIds: ['side', 'home'], bot: 'bot-1' },
    p2: { id: 'p2', activeTabId: 'm1', tabOrder: ['m1'], recentTabIds: ['m1'] },
    p3: { id: 'p3', activeTabId: 'a1', tabOrder: ['a1'], recentTabIds: ['a1'] },
  },
  layout: { type: 'split', direction: 'horizontal', first: { type: 'leaf', groupId: 'p1' },
    second: { type: 'split', direction: 'horizontal', first: { type: 'leaf', groupId: 'p2' }, second: { type: 'leaf', groupId: 'p3' }, ratio: 0.5 },
    ratio: 0.46 },
  focusedGroupId: 'p2',
};

test("a bot's group holding other workspaces' chats splits into one group per workspace, each named, the voice kept", async () => {
  saved.clear();
  saved.set('fire.split-layout.groups', JSON.stringify({ main: { kind: 'bot', botId: 'bot-1', homeWorkspaceKey: 'H' }, windows: [],
    layout: { type: 'leaf', groupId: MAIN_GROUP }, focused: MAIN_GROUP }));
  saved.set('fire.split-layout.workspace', 'H');
  saved.set('fire.split-layout.ws:H', JSON.stringify(HIS));
  // M's own layout, kept before: m1 and m2 side by side.
  saved.set('fire.split-layout.ws:M', JSON.stringify({ groups: { q1: { id: 'q1', activeTabId: 'm1', tabOrder: ['m1'] }, q2: { id: 'q2', activeTabId: 'm2', tabOrder: ['m2'] } },
    layout: { type: 'split', direction: 'horizontal', first: { type: 'leaf', groupId: 'q1' }, second: { type: 'leaf', groupId: 'q2' }, ratio: 0.5 }, focusedGroupId: 'q1' }));
  const fresh = await import(`../src/orca/store/split-store.ts?kept=${Date.now()}`);
  fresh.setWorkspaceLookup((tab: string) => OWNER[tab] ?? null);
  fresh.setClaimLookup((id: string) => (id === 'H' ? { kind: 'bot', botId: 'bot-1', homeWorkspaceKey: 'H' } : { kind: 'workspace', workspaceKey: id }));
  const s = () => fresh.useSplitStore.getState();
  const tabs = (key: string) => Object.values(fresh.layoutOfGroup(s(), key)?.groups ?? {}).flatMap((g: { tabOrder: string[] }) => g.tabOrder);
  assert.equal(connectedTab(s()), 'm1');
  s().reclaimBots();
  s().separateWorkspaces();
  assert.deepEqual(groupKeys(s().windowGroups), [MAIN_GROUP, 'w2', 'w3']);
  assert.deepEqual(s().windowGroups.main, { kind: 'bot', botId: 'bot-1', homeWorkspaceKey: 'H' });
  assert.deepEqual(tabs(MAIN_GROUP), ['home', 'side'], "the bot's group keeps the bot's pane alone");
  assert.deepEqual(s().windowGroups.windows.map((entry: { windowKey: string }) => entry.windowKey), ['w2', 'w3']);
  assert.deepEqual(tabs('w2'), ['m1', 'm2'], "M's chat joins M's own kept layout");
  assert.deepEqual(tabs('w3'), ['a1']);
  assert.equal(s().windowGroups.focused, 'w2', 'the voice stays on its chat, now in its own group');
  assert.equal(connectedTab(s()), 'm1');
  // Once apart, nothing more moves; after a restart the groups come back as they are now.
  const before = JSON.stringify(s().windowGroups);
  s().separateWorkspaces();
  assert.equal(JSON.stringify(s().windowGroups), before);
  const again = await import(`../src/orca/store/split-store.ts?kept-again=${Date.now()}`);
  assert.equal(JSON.stringify(again.useSplitStore.getState().windowGroups), before);
  assert.deepEqual(Object.values(again.layoutOfGroup(again.useSplitStore.getState(), MAIN_GROUP)!.groups)
    .flatMap((g: { tabOrder: string[] }) => g.tabOrder), ['home', 'side']);
});

test("a floor kept before groups, with no workspace shown, becomes one group per workspace", async () => {
  saved.clear();
  saved.set('fire.split-layout', JSON.stringify({ ...HIS, groups: { ...HIS.groups, p1: { ...HIS.groups.p1, bot: undefined } }, focusedGroupId: 'p3' }));
  const fresh = await import(`../src/orca/store/split-store.ts?floor=${Date.now()}`);
  fresh.setWorkspaceLookup((tab: string) => OWNER[tab] ?? null);
  fresh.setClaimLookup((id: string) => ({ kind: 'workspace', workspaceKey: id }));
  const s = () => fresh.useSplitStore.getState();
  const tabs = (key: string) => Object.values(fresh.layoutOfGroup(s(), key)?.groups ?? {}).flatMap((g: { tabOrder: string[] }) => g.tabOrder);
  s().separateWorkspaces();
  assert.deepEqual(s().windowGroups.main, { kind: 'workspace', workspaceKey: 'A' }, "the main group shows the voice's workspace");
  assert.deepEqual(tabs(MAIN_GROUP), ['a1']);
  assert.deepEqual(groupKeys(s().windowGroups).map((key: string) => tabs(key)), [['a1'], ['home', 'side'], ['m1']]);
  assert.equal(connectedTab(s()), 'a1');
});

test("a bot's group with none of the bot's chats left shows the workspace of the chats it holds, the rest apart", async () => {
  saved.clear();
  saved.set('fire.split-layout.groups', JSON.stringify({ main: { kind: 'bot', botId: 'bot-1', homeWorkspaceKey: 'H' }, windows: [],
    layout: { type: 'leaf', groupId: MAIN_GROUP }, focused: MAIN_GROUP }));
  const { p1: _bot, ...rest } = HIS.groups;
  saved.set('fire.split-layout.ws:H', JSON.stringify({ ...HIS, groups: rest, focusedGroupId: 'p3',
    layout: { type: 'split', direction: 'horizontal', first: { type: 'leaf', groupId: 'p2' }, second: { type: 'leaf', groupId: 'p3' }, ratio: 0.5 } }));
  const fresh = await import(`../src/orca/store/split-store.ts?no-bot=${Date.now()}`);
  fresh.setWorkspaceLookup((tab: string) => OWNER[tab] ?? null);
  fresh.setClaimLookup((id: string) => (id === 'H' ? { kind: 'bot', botId: 'bot-1', homeWorkspaceKey: 'H' } : { kind: 'workspace', workspaceKey: id }));
  const s = () => fresh.useSplitStore.getState();
  const tabs = (key: string) => Object.values(fresh.layoutOfGroup(s(), key)?.groups ?? {}).flatMap((g: { tabOrder: string[] }) => g.tabOrder);
  s().separateWorkspaces();
  assert.deepEqual(s().windowGroups.main, { kind: 'workspace', workspaceKey: 'A' }, "no longer the bot's: the voice's workspace");
  assert.deepEqual(groupKeys(s().windowGroups).map((key: string) => tabs(key)), [['a1'], ['m1']]);
  assert.equal(connectedTab(s()), 'a1');
  // The sidebar picking the bot never puts it in place of A (it opens beside where Orca's codec admits its claim; this
  // fixture's home is no folder key, so it admits none); picking A again keeps A where it is.
  s().showWorkspace('H');
  assert.deepEqual(s().windowGroups.main, { kind: 'workspace', workspaceKey: 'A' }, 'A keeps the main group');
  s().showWorkspace('A');
  assert.equal(s().windowGroups.focused, MAIN_GROUP);
  assert.deepEqual(s().windowGroups.main, { kind: 'workspace', workspaceKey: 'A' });
});

test("a chat of another workspace dragged in from the rows opens in its own workspace's group", async () => {
  const s = () => useSplitStore.getState();
  const pane = Object.keys(layoutOfGroup(s(), s().windowGroups.focused)!.groups)[0]!;
  const ws = s().workspace;
  assert.equal(ws, 'A');
  s().dropTab({ kind: 'tab', groupId: '', unifiedTabId: 'm2', label: '', agent: '' } as never, { groupId: pane, zone: 'right' });
  assert.ok(!tabsOf(MAIN_GROUP).includes('m2'), "not in A's panes");
  assert.equal(s().workspace, 'M');
  assert.ok(tabsOf(s().windowGroups.focused).includes('m2'));
});

test("closing the last chat of a group closes the group, its space to its neighbours, also after a reload", async () => {
  const s = () => useSplitStore.getState();
  // Three groups: A on the main group, M and the bot beside it.
  s().showWorkspace('A');
  s().openChat('a1');
  s().openBeside({ kind: 'workspace', workspaceKey: 'M' });
  s().openChat('m1');
  s().openBeside({ kind: 'bot', botId: 'bot-1', homeWorkspaceKey: 'folder:H' });
  s().openBot({ bot: 'bot-1', home: 'home', open: ['home'] });
  const keys = groupKeys(s().windowGroups);
  assert.equal(keys.length, 3);
  const [, middle, right] = keys as [string, string, string];
  // A group beside the main one: its last chat closes, the group goes.
  for (const tab of tabsOf(middle)) s().closeTab(tab);
  assert.deepEqual(groupKeys(s().windowGroups), [MAIN_GROUP, right], 'the emptied group closed');
  assert.ok(!s().windowGroups.windows.some((entry) => entry.windowKey === middle));
  // The main group: its last chat closes, the group on its right takes its place, panes and all.
  const rightTabs = tabsOf(right);
  for (const tab of tabsOf(MAIN_GROUP)) s().closeTab(tab);
  assert.deepEqual(groupKeys(s().windowGroups), [MAIN_GROUP], 'one group left');
  assert.deepEqual(s().windowGroups.layout, { type: 'leaf', groupId: MAIN_GROUP }, 'its space went to its neighbour');
  assert.deepEqual(s().windowGroups.main, { kind: 'bot', botId: 'bot-1', homeWorkspaceKey: 'folder:H' });
  assert.deepEqual(tabsOf(MAIN_GROUP), rightTabs, 'the neighbour keeps its chats');
  // The last group stays, empty, as Orca's main window does.
  for (const tab of tabsOf(MAIN_GROUP)) s().closeTab(tab);
  assert.deepEqual(groupKeys(s().windowGroups), [MAIN_GROUP]);
  // After a reload the closed groups stay closed.
  const fresh = await import(`../src/orca/store/split-store.ts?closed-empty=${Date.now()}`);
  assert.deepEqual(groupKeys(fresh.useSplitStore.getState().windowGroups), [MAIN_GROUP]);
});

test("a window kept with an empty group (a build before this fix) heals on load: the empty group is gone", async () => {
  const { openBeside, ONE_GROUP } = await import('../src/orca/store/window-groups.ts');
  const groups = openBeside({ ...ONE_GROUP, main: { kind: 'workspace', workspaceKey: 'A' } }, { kind: 'workspace', workspaceKey: 'M' });
  assert.deepEqual(groupKeys(groups), [MAIN_GROUP, 'w2']);
  saved.set('fire.split-layout.groups', JSON.stringify({ ...groups, focused: 'w2' }));
  saved.set('fire.split-layout.ws:A', JSON.stringify({ groups: { p1: { id: 'p1', tabOrder: [], activeTabId: null } }, layout: { type: 'leaf', groupId: 'p1' }, focusedGroupId: 'p1' }));
  saved.set('fire.split-layout.ws:M', JSON.stringify({ groups: { p2: { id: 'p2', tabOrder: ['m1'], activeTabId: 'm1' } }, layout: { type: 'leaf', groupId: 'p2' }, focusedGroupId: 'p2' }));
  const fresh = await import(`../src/orca/store/split-store.ts?healed=${Date.now()}`);
  const now = fresh.useSplitStore.getState();
  assert.deepEqual(groupKeys(now.windowGroups), [MAIN_GROUP]);
  assert.deepEqual(now.windowGroups.main, { kind: 'workspace', workspaceKey: 'M' });
  assert.deepEqual(Object.values(fresh.layoutOfGroup(now, MAIN_GROUP)!.groups).flatMap((g: { tabOrder: string[] }) => g.tabOrder), ['m1']);
});

test("the main group moved right, then emptied: its neighbour takes its place, its room to its neighbours, also after a reload", async () => {
  OWNER.o1 = 'O';
  // A window that starts with one empty group (no groups kept, no workspace shown).
  saved.delete('fire.split-layout.groups');
  saved.delete('fire.split-layout.workspace');
  const fresh = await import(`../src/orca/store/split-store.ts?moved-main=${Date.now()}`);
  fresh.setWorkspaceLookup((tab: string) => OWNER[tab] ?? null);
  fresh.setClaimLookup((id: string) => ({ kind: 'workspace', workspaceKey: id }));
  const s = () => fresh.useSplitStore.getState();
  const tabs = (key: string) => Object.values(fresh.layoutOfGroup(s(), key)?.groups ?? {}).flatMap((g) => (g as { tabOrder: string[] }).tabOrder);
  s().showWorkspace('A');
  s().openChat('a1');
  s().openBeside({ kind: 'workspace', workspaceKey: 'M' });
  s().openChat('m1');
  s().openBeside({ kind: 'workspace', workspaceKey: 'O' });
  s().openChat('o1');
  const [, w2, w3] = groupKeys(s().windowGroups) as [string, string, string];
  // Dragged by its strip to the right of the group beside it.
  s().moveGroup(MAIN_GROUP, w2, 'right');
  assert.deepEqual(groupKeys(s().windowGroups), [w2, MAIN_GROUP, w3], 'the main group sits in the middle');
  // Its last chat closes: the group after it takes its claim, panes and place.
  for (const tab of tabs(MAIN_GROUP)) s().closeTab(tab);
  assert.deepEqual(groupKeys(s().windowGroups), [w2, MAIN_GROUP], 'the emptied main group closed; its neighbour is the main group now');
  assert.deepEqual(s().windowGroups.main, { kind: 'workspace', workspaceKey: 'O' });
  assert.deepEqual(tabs(MAIN_GROUP), ['o1'], 'the neighbour keeps its chats');
  assert.deepEqual(tabs(w2), ['m1'], 'the other group is untouched');
  assert.equal(s().windowGroups.layout.type === 'split' && s().windowGroups.layout.direction, 'horizontal');
  // After a reload the window is as it was left.
  const again = await import(`../src/orca/store/split-store.ts?moved-main-reload=${Date.now()}`);
  const back = again.useSplitStore.getState();
  assert.deepEqual(groupKeys(back.windowGroups), [w2, MAIN_GROUP]);
  assert.deepEqual(back.windowGroups.main, { kind: 'workspace', workspaceKey: 'O' });
  // Emptied again, now rightmost: the group before it takes over; the last group stays.
  for (const tab of tabs(MAIN_GROUP)) s().closeTab(tab);
  assert.deepEqual(groupKeys(s().windowGroups), [MAIN_GROUP]);
  assert.deepEqual(tabs(MAIN_GROUP), ['m1']);
});

test("the first group closes by its X too: its neighbour keeps its tabs, and the closed one's come back when it opens again", () => {
  setWorkspaceLookup((tab) => OWNER[tab] ?? null);
  setClaimLookup((id) => (id === 'H' ? { kind: 'bot', botId: 'bot-1', homeWorkspaceKey: 'folder:H' } : { kind: 'workspace', workspaceKey: id }));
  store().openChat('m1');
  while (groupKeys(store().windowGroups).length > 1) store().moveBack(groupKeys(store().windowGroups).find((key) => !tabsOf(key).includes('m1'))!);
  assert.deepEqual(tabsOf(MAIN_GROUP), ['m1']);
  store().openBeside({ kind: 'bot', botId: 'bot-1', homeWorkspaceKey: 'folder:H' });
  store().openChat('home');
  store().openChat('side');
  const first = tabsOf(MAIN_GROUP);
  const firstClaim = store().windowGroups.main;
  assert.ok(first.length);
  const panes = Object.keys(layoutOfGroup(store(), 'w2')!.groups);
  store().moveBack(MAIN_GROUP);
  assert.deepEqual(groupKeys(store().windowGroups), [MAIN_GROUP]);
  assert.deepEqual(tabsOf(MAIN_GROUP), ['home', 'side']);
  assert.deepEqual(Object.keys(layoutOfGroup(store(), MAIN_GROUP)!.groups), panes, 'the very same panes');
  store().openBeside(firstClaim!);
  assert.deepEqual(tabsOf('w2'), first);
});
