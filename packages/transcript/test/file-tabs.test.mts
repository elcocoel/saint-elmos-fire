// Files open as tabs beside the chat, Orca's way, and the voice never
// follows a file (packages/transcript/src/orca/store/split-model.ts).
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  activateTab,
  closeOtherFiles,
  closeTab,
  connectedTab,
  dropTab,
  EMPTY_SPLIT,
  fileTabId,
  groupOfTab,
  isFileTab,
  openChat,
  openFileBeside,
  parseFileTab,
  prune,
  remapFileTabs,
  validSplit,
  type SplitState,
} from '../src/orca/store/split-model.ts';
import type { TabDragItemData } from '../src/orca/components/tab-group/tab-drag-data.ts';

const CHAT = 'codex_00000000_0000_0000_0000_00000000file';
const OTHER = 'claude_00000000_0000_0000_0000_0000000other';
const README = fileTabId(CHAT, '/ws/README.md');
const APP = fileTabId(CHAT, '/ws/src/app:with:colons.ts');
const drag = (id: string): TabDragItemData => ({ kind: 'tab', groupId: null, unifiedTabId: id, label: id });
const leaves = (state: SplitState): string[] => {
  const walk = (node: SplitState['layout']): string[] => (!node ? [] : node.type === 'leaf' ? [node.groupId] : [...walk(node.first), ...walk(node.second)]);
  return walk(state.layout);
};

test('a file tab names its chat and its path (a path may hold colons; a chat id never does)', () => {
  assert.deepEqual(parseFileTab(APP), { sessionId: CHAT, path: '/ws/src/app:with:colons.ts' });
  assert.equal(isFileTab(README), true);
  assert.equal(isFileTab(CHAT), false);
  assert.equal(parseFileTab(CHAT), null);
  assert.equal(parseFileTab('file:'), null);
});

test('a file an app’s page opens has no chat: its tab holds the whole path, and stays while its owner "" is kept', () => {
  const tab = fileTabId('', '/home/.claude/CLAUDE.md');
  assert.deepEqual(parseFileTab(tab), { sessionId: '', path: '/home/.claude/CLAUDE.md' });
  const open = openFileBeside(openChat(EMPTY_SPLIT, CHAT), tab, null);
  assert.ok(groupOfTab(prune(open, new Set([CHAT, ''])), tab));
});

test('alone, the chat’s pane splits right for the file, and focus (the voice) stays on the chat', () => {
  const one = openChat(EMPTY_SPLIT, CHAT);
  const chatPane = one.focusedGroupId!;
  const two = openFileBeside(one, README, chatPane);
  assert.equal(two.layout?.type, 'split');
  if (two.layout?.type !== 'split') return;
  assert.equal(two.layout.direction, 'horizontal');
  assert.deepEqual(leaves(two)[0], chatPane);
  const filePane = leaves(two)[1]!;
  assert.deepEqual(two.groups[filePane]!.tabOrder, [README]);
  assert.equal(two.focusedGroupId, chatPane);
  assert.equal(connectedTab(two), CHAT);
});

test('the next file joins the neighbouring pane; a file already open is shown where it is', () => {
  const one = openChat(EMPTY_SPLIT, CHAT);
  const chatPane = one.focusedGroupId!;
  const two = openFileBeside(one, README, chatPane);
  const filePane = leaves(two)[1]!;
  const three = openFileBeside(two, APP, chatPane);
  assert.equal(leaves(three).length, 2);
  assert.deepEqual(three.groups[filePane]!.tabOrder, [README, APP]);
  assert.equal(three.groups[filePane]!.activeTabId, APP);
  const again = openFileBeside(three, README, chatPane);
  assert.deepEqual(again.groups[filePane]!.tabOrder, [README, APP]);
  assert.equal(again.groups[filePane]!.activeTabId, README);
  assert.equal(again.focusedGroupId, chatPane);
  assert.equal(openFileBeside(again, README, chatPane), again); // already in front: nothing changes
});

test('with a chat in each of two panes, a file opens in the other pane, never moving the voice', () => {
  const one = openChat(EMPTY_SPLIT, CHAT);
  const two = dropTab(openChat(one, OTHER), drag(OTHER), { groupId: one.focusedGroupId!, zone: 'right' });
  const [left, right] = leaves(two);
  const focused = activateTab(two, left!, CHAT);
  const opened = openFileBeside(focused, README, left);
  assert.equal(leaves(opened).length, 2);
  assert.equal(groupOfTab(opened, README), right);
  assert.equal(opened.focusedGroupId, left);
  assert.equal(connectedTab(opened), CHAT);
});

test('a click on a file tab shows it without taking focus; with a file in front the voice stays on the pane’s chat', () => {
  const one = openChat(EMPTY_SPLIT, CHAT);
  const chatPane = one.focusedGroupId!;
  const two = openFileBeside(one, README, chatPane);
  const filePane = leaves(two)[1]!;
  const clicked = activateTab(two, filePane, README);
  assert.equal(clicked.focusedGroupId, chatPane);
  assert.equal(connectedTab(clicked), CHAT);
  // A file dragged into the chat's own pane: in front there, and the voice is still that pane's chat.
  const merged = dropTab(two, drag(README), { groupId: chatPane, zone: 'center' });
  assert.equal(merged.groups[chatPane]!.activeTabId, README);
  assert.equal(merged.focusedGroupId, chatPane);
  assert.equal(connectedTab(merged), CHAT);
  // Back on the chat's tab, the chat is in front again.
  assert.equal(connectedTab(activateTab(merged, chatPane, CHAT)), CHAT);
});

test('a file dragged to an edge splits there, and focus stays where it was', () => {
  const one = openChat(EMPTY_SPLIT, CHAT);
  const chatPane = one.focusedGroupId!;
  const two = openFileBeside(one, README, chatPane);
  const three = openFileBeside(two, APP, chatPane);
  const split = dropTab(three, drag(APP), { groupId: leaves(three)[1]!, zone: 'down' });
  assert.equal(leaves(split).length, 3);
  assert.equal(split.focusedGroupId, chatPane);
  assert.equal(connectedTab(split), CHAT);
});

test('closing a file tab, Close Others, and the layout kept across a reload', () => {
  const one = openChat(EMPTY_SPLIT, CHAT);
  const chatPane = one.focusedGroupId!;
  const three = openFileBeside(openFileBeside(one, README, chatPane), APP, chatPane);
  const filePane = leaves(three)[1]!;
  const others = closeOtherFiles(three, APP);
  assert.deepEqual(others.groups[filePane]!.tabOrder, [APP]);
  const closed = closeTab(others, APP);
  assert.equal(leaves(closed).length, 1);
  assert.equal(closed.focusedGroupId, chatPane);
  const kept = validSplit(JSON.parse(JSON.stringify(three)));
  assert.deepEqual(kept, three);
});

test('a file tab stays while its chat is known, hidden too, and goes with it', () => {
  const one = openChat(EMPTY_SPLIT, CHAT);
  const two = openFileBeside(one, README, one.focusedGroupId!);
  assert.deepEqual(prune(two, new Set([CHAT])), two);
  const hidden = prune(two, new Set<string>(), new Set([CHAT]));
  assert.ok(groupOfTab(hidden, README));
  assert.equal(groupOfTab(hidden, CHAT), null);
  const gone = prune(two, new Set([OTHER]), new Set([OTHER]));
  assert.equal(groupOfTab(gone, README), null);
});

test('a link inside an open file opens in that file’s pane (where the reader looks), not the chat’s', async () => {
  const { openFileInPane } = await import('../src/orca/store/split-model.ts');
  const one = openChat(EMPTY_SPLIT, CHAT);
  const chatPane = one.focusedGroupId!;
  const two = openFileBeside(one, README, chatPane);
  const filePane = leaves(two)[1]!;
  const three = openFileInPane(two, APP, filePane);
  assert.deepEqual(three.groups[filePane]!.tabOrder, [README, APP]);
  assert.equal(three.groups[chatPane]!.activeTabId, CHAT);
  assert.equal(connectedTab(three), CHAT);
  assert.equal(openFileInPane(three, README, filePane).groups[filePane]!.activeTabId, README);
});

test('a preview replaces the previous preview while a pinned file survives in its pane', async () => {
  const { openPreview, toggleFilePin } = await import('../src/orca/store/split-model.ts');
  assert.equal(typeof openPreview, 'function');
  const chat = openChat(EMPTY_SPLIT, CHAT);
  const first = openPreview(chat, README, chat.focusedGroupId);
  const next = openPreview(first, APP, chat.focusedGroupId);
  assert.equal(groupOfTab(next, README), null);
  const pinned = toggleFilePin(next, APP);
  const again = openPreview(pinned, README, chat.focusedGroupId);
  assert.equal(groupOfTab(again, APP), groupOfTab(again, README));
  assert.equal(again.focusedGroupId, chat.focusedGroupId);
  assert.equal(groupOfTab(closeOtherFiles(again, README), APP), groupOfTab(again, APP));
  assert.equal(groupOfTab(closeOtherFiles(toggleFilePin(again, APP), README), APP), null);
});

test('remapping open files keeps their pane, order, focus, pin and preview', () => {
  const source = fileTabId(CHAT, '/ws/docs/chapter:01.md');
  const otherFile = fileTabId(CHAT, '/ws/docs/next.md');
  const destination = fileTabId(CHAT, '/ws/archive/chapter:01.md');
  const nextDestination = fileTabId(CHAT, '/ws/archive/next.md');
  const one = openChat(EMPTY_SPLIT, CHAT);
  const two = openFileBeside(openFileBeside(one, source), otherFile);
  const pane = groupOfTab(two, source)!;
  const before = { ...two, groups: { ...two.groups, [pane]: {
    ...two.groups[pane]!, pinnedFileIds: [source], previewFileId: otherFile,
  } } };
  const after = remapFileTabs(before, (file) => file.sessionId === CHAT && file.path.startsWith('/ws/docs/')
    ? file.path.replace('/ws/docs/', '/ws/archive/') : null);
  assert.equal(after.layout, before.layout);
  assert.equal(after.focusedGroupId, before.focusedGroupId);
  assert.deepEqual(after.groups[pane]!.tabOrder, [destination, nextDestination]);
  assert.deepEqual(after.groups[pane]!.pinnedFileIds, [destination]);
  assert.equal(after.groups[pane]!.previewFileId, nextDestination);
  assert.equal(after.groups[pane]!.activeTabId, nextDestination);
  assert.deepEqual(after.groups[pane]!.recentTabIds, [destination, nextDestination]);
  assert.equal(connectedTab(after), CHAT);
});

test('a moved tab takes the place of an open missing destination without duplicating the id', () => {
  const source = fileTabId(CHAT, '/ws/source.md');
  const target = fileTabId(CHAT, '/ws/target.md');
  const state = openFileBeside(openFileBeside(openChat(EMPTY_SPLIT, CHAT), source), target);
  const pane = groupOfTab(state, source)!;
  const result = remapFileTabs(state, ({ path }) => path === '/ws/source.md' ? '/ws/target.md' : null);
  assert.deepEqual(result.groups[pane]!.tabOrder, [target]);
  assert.equal(result.groups[pane]!.activeTabId, target);
  assert.equal(connectedTab(result), CHAT);
});
