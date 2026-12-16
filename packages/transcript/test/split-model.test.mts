// Companion tests (split panes): the split model over Orca's layout tree
// (packages/transcript/src/orca/store/split-model.ts).
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  activateTab,
  agentTabId,
  isAgentTab,
  isChatTab,
  parseAgentTab,
  closeTab,
  connectedTab,
  dropTab,
  EMPTY_SPLIT,
  emptyFloor,
  fileTabId,
  openFileBeside,
  toggleFilePin,
  groupOfTab,
  openChat,
  openChatIn,
  openTerminal,
  parseTerminalTab,
  prune,
  replaceTab,
  terminalTabId,
  setRatio,
  validSplit,
  type SplitState,
} from '../src/orca/store/split-model.ts';
import type { TabDragItemData } from '../src/orca/components/tab-group/tab-drag-data.ts';

const drag = (id: string, groupId: string | null = null): TabDragItemData => ({ kind: 'tab', groupId, unifiedTabId: id, label: id });

function twoPanes(): SplitState {
  const one = openChat(EMPTY_SPLIT, 'a');
  return dropTab(one, drag('b'), { groupId: one.focusedGroupId!, zone: 'right' });
}

test('the first chat opens one pane, focused; the next opens as a tab in the focused pane', () => {
  const one = openChat(EMPTY_SPLIT, 'a');
  assert.equal(one.layout?.type, 'leaf');
  assert.equal(connectedTab(one), 'a');
  const two = openChat(one, 'b');
  assert.deepEqual(two.groups[two.focusedGroupId!].tabOrder, ['a', 'b']);
  assert.equal(connectedTab(two), 'b');
});

test('a drop on an edge splits beside that pane and focuses the new one', () => {
  const state = twoPanes();
  assert.equal(state.layout?.type, 'split');
  if (state.layout?.type !== 'split') return;
  assert.equal(state.layout.direction, 'horizontal');
  assert.equal(connectedTab(state), 'b');
  assert.notEqual(groupOfTab(state, 'a'), groupOfTab(state, 'b'));
});

test('focus moves only through an explicit action, and a repeat changes nothing', () => {
  const state = twoPanes();
  const left = groupOfTab(state, 'a')!;
  const focused = activateTab(state, left, 'a');
  assert.equal(connectedTab(focused), 'a');
  assert.equal(activateTab(focused, left, 'a'), focused);
  assert.equal(openChat(focused, 'a'), focused);
});

test('a chat sits in one pane: opening it again focuses where it is', () => {
  const state = twoPanes();
  const back = openChat(state, 'a');
  assert.equal(back.focusedGroupId, groupOfTab(state, 'a'));
  assert.equal(Object.values(back.groups).flatMap((g) => g.tabOrder).filter((id) => id === 'a').length, 1);
});

test("closing a pane's last tab collapses the split and its sibling takes focus", () => {
  const state = twoPanes();
  const closed = closeTab(state, 'b');
  assert.equal(closed.layout?.type, 'leaf');
  assert.equal(connectedTab(closed), 'a');
  assert.equal(Object.keys(closed.groups).length, 1);
  // A workspace's only pane stays when its last tab closes (Orca's closeUnifiedTab, tabs-close-actions.ts:175); the floor
  // draws it as its empty floor, and a saved one is a valid layout.
  const empty = closeTab(closed, 'a');
  assert.equal(empty.layout?.type, 'leaf');
  assert.deepEqual(Object.values(empty.groups).map((group) => group.tabOrder), [[]]);
  assert.equal(emptyFloor(empty), true);
  assert.equal(connectedTab(empty), null);
  assert.deepEqual(validSplit(JSON.parse(JSON.stringify(empty)))?.layout, empty.layout);
  const again = openChat(empty, 'c');
  assert.equal(emptyFloor(again), false);
  assert.deepEqual(Object.values(again.groups).map((group) => group.tabOrder), [['c']], 'the next chat opens in it');
});

test("a closed tab's successor is Orca's: the last used, else its right-hand neighbour", () => {
  let state = openChat(openChat(openChat(EMPTY_SPLIT, 'a'), 'b'), 'c');
  const group = state.focusedGroupId!;
  state = activateTab(state, group, 'b');
  assert.equal(state.groups[group]!.activeTabId, 'b');
  assert.equal(closeTab(state, 'b').groups[group]!.activeTabId, 'c', 'c was used before b');
  const fresh = { ...state, groups: { ...state.groups, [group]: { ...state.groups[group]!, recentTabIds: [] } } };
  assert.equal(closeTab(fresh, 'b').groups[group]!.activeTabId, 'c', 'no history: the right-hand neighbour');
});

test('a centre drop moves the tab into that pane; its old pane collapses', () => {
  const state = twoPanes();
  const left = groupOfTab(state, 'a')!;
  const merged = dropTab(state, drag('b', groupOfTab(state, 'b')), { groupId: left, zone: 'center' });
  assert.equal(merged.layout?.type, 'leaf');
  assert.deepEqual(merged.groups[left].tabOrder, ['a', 'b']);
  assert.equal(connectedTab(merged), 'b');
});

test('the ratio is set by node path, within the layout tree', () => {
  const state = setRatio(twoPanes(), '', 0.3);
  assert.equal(state.layout?.type === 'split' ? state.layout.ratio : null, 0.3);
});

// A 2x2 made Orca's way: split right, then split each column down. Each divider is one split.
function grid(): SplitState {
  const leaf = (groupId: string) => ({ type: 'leaf' as const, groupId });
  const g = (id: string) => ({ id, activeTabId: id, tabOrder: [id], recentTabIds: [id] });
  return {
    groups: { a: g('a'), b: g('b'), c: g('c'), d: g('d') },
    layout: {
      type: 'split', direction: 'horizontal', ratio: 0.5,
      first: { type: 'split', direction: 'vertical', ratio: 0.5, first: leaf('a'), second: leaf('c') },
      second: { type: 'split', direction: 'vertical', ratio: 0.5, first: leaf('b'), second: leaf('d') },
    },
    focusedGroupId: 'a',
  };
}

test('in a 2x2, a divider changes only its own split: the left column\'s line leaves the right column and the middle line', () => {
  const state = setRatio(grid(), 'first', 0.7);
  const root = state.layout!;
  assert.ok(root.type === 'split' && root.first.type === 'split' && root.second.type === 'split');
  assert.equal(root.first.ratio, 0.7);
  assert.equal(root.second.ratio, 0.5);
  assert.equal(root.ratio, 0.5);
  const right = setRatio(grid(), 'second', 0.2).layout!;
  assert.ok(right.type === 'split' && right.first.type === 'split' && right.second.type === 'split');
  assert.deepEqual([right.ratio, right.first.ratio, right.second.ratio], [0.5, 0.5, 0.2]);
});

test('a ratio that did not change, or a path that names no split, leaves the state as it was (nothing saved)', () => {
  const state = grid();
  assert.equal(setRatio(state, 'first', 0.5), state);
  assert.equal(setRatio(state, 'first.first', 0.4), state, 'a leaf is not a split');
  assert.equal(setRatio(state, 'third', 0.4), state);
  assert.equal(setRatio(EMPTY_SPLIT, '', 0.4), EMPTY_SPLIT);
});

test('prune drops chats the tree no longer lists; an unchanged prune returns the same state', () => {
  const state = twoPanes();
  assert.equal(prune(state, new Set(['a', 'b'])), state);
  const pruned = prune(state, new Set(['a']));
  assert.equal(pruned.layout?.type, 'leaf');
  assert.equal(groupOfTab(pruned, 'b'), null);
});

test('a saved layout is used only when its tree and groups agree', () => {
  const state = twoPanes();
  assert.deepEqual(validSplit(JSON.parse(JSON.stringify(state))), state);
  assert.equal(validSplit({ groups: {}, layout: { type: 'leaf', groupId: 'x' }, focusedGroupId: null }), null);
  assert.equal(validSplit('nonsense'), null);
});

test('a pane\'s "+": the new chat opens in that pane, which takes focus, even when another pane is focused', () => {
  const state = twoPanes(); // 'b' (right) is focused
  const left = groupOfTab(state, 'a')!;
  const next = openChatIn(state, left, 'c');
  assert.equal(next.focusedGroupId, left);
  assert.deepEqual(next.groups[left].tabOrder, ['a', 'c']);
  assert.equal(connectedTab(next), 'c');
  assert.deepEqual(next.groups[groupOfTab(state, 'b')!].tabOrder, ['b']); // the other pane is untouched
  assert.equal(next.layout, state.layout);
});

test('a "+" whose pane has gone, or a chat already open, falls back to the sidebar\'s rule', () => {
  const state = twoPanes();
  const gone = openChatIn(state, 'no-such-pane', 'c');
  assert.deepEqual(gone, openChat(state, 'c'));
  const left = groupOfTab(state, 'a')!;
  const again = openChatIn(state, left, 'b'); // 'b' sits in the right pane: it stays there and is shown
  assert.equal(groupOfTab(again, 'b'), groupOfTab(state, 'b'));
  assert.equal(Object.values(again.groups).flatMap((g) => g.tabOrder).filter((id) => id === 'b').length, 1);
});

test('a terminal opens as a tab in the focused pane; the layout and focus stay as they were', () => {
  const panes = twoPanes();
  const focused = panes.focusedGroupId!;
  const term = terminalTabId('orca', 'term_1');
  const next = openTerminal(panes, term);
  assert.deepEqual(next.layout, panes.layout);
  assert.equal(next.focusedGroupId, focused);
  assert.deepEqual(next.groups[focused].tabOrder, [...panes.groups[focused].tabOrder, term]);
  assert.equal(next.groups[focused].activeTabId, term);
  assert.equal(connectedTab(next), connectedTab(panes), 'the voice stays on the chat behind the terminal');
  assert.deepEqual(parseTerminalTab(term), { home: 'orca', handle: 'term_1' });
});

test('a terminal for a named pane lands there; one already open is shown where it is', () => {
  const panes = twoPanes();
  const other = Object.keys(panes.groups).find((id) => id !== panes.focusedGroupId)!;
  const term = terminalTabId('orca', 'term_2');
  const there = openTerminal(panes, term, other);
  assert.equal(there.groups[other].activeTabId, term);
  assert.equal(there.focusedGroupId, panes.focusedGroupId, 'a terminal never takes focus');
  const back = activateTab(there, other, there.groups[other].tabOrder[0]);
  assert.equal(openTerminal(back, term, panes.focusedGroupId).groups[other].activeTabId, term);
});

test('with no panes a terminal is the first pane; closing it shows the tab before it', () => {
  const term = terminalTabId('orca', 'term_3');
  const alone = openTerminal(EMPTY_SPLIT, term);
  assert.equal(alone.layout?.type, 'leaf');
  assert.equal(connectedTab(alone), null);
  const chat = openChat(EMPTY_SPLIT, 'a');
  const withTerm = openTerminal(chat, term);
  const closed = closeTab(withTerm, term);
  assert.equal(closed.groups[closed.focusedGroupId!].activeTabId, 'a');
});

test('a click on a terminal tab shows it and leaves focus; the prune keeps it', () => {
  const panes = twoPanes();
  const other = Object.keys(panes.groups).find((id) => id !== panes.focusedGroupId)!;
  const term = terminalTabId('orca', 'term_4');
  const there = openTerminal(panes, term, other);
  const behind = activateTab(there, other, there.groups[other].tabOrder[0]);
  const back = activateTab(behind, panes.focusedGroupId!, behind.groups[panes.focusedGroupId!].activeTabId!);
  const shown = activateTab(back, other, term);
  assert.equal(shown.groups[other].activeTabId, term);
  assert.equal(shown.focusedGroupId, panes.focusedGroupId, 'focus stays where it was');
  const pruned = prune(shown, new Set(['a', 'b']));
  assert.ok(groupOfTab(pruned, term), 'the prune leaves a terminal');
});

test('a terminal agent is a chat: it takes focus, voice and typing; the prune keeps it while its app lists it', () => {
  const panes = twoPanes();
  const other = Object.keys(panes.groups).find((id) => id !== panes.focusedGroupId)!;
  const agent = agentTabId('orca', 'term_5');
  assert.deepEqual(parseAgentTab(agent), { home: 'orca', handle: 'term_5' });
  assert.ok(isAgentTab(agent) && isChatTab(agent));
  const opened = openChatIn(panes, other, agent);
  assert.equal(opened.groups[other].activeTabId, agent);
  assert.equal(opened.focusedGroupId, other, 'its pane takes focus, as a chat\'s does');
  assert.equal(connectedTab(opened), agent, 'voice and typing follow it: the composer types into its terminal');
  const away = activateTab(opened, panes.focusedGroupId!, opened.groups[panes.focusedGroupId!].activeTabId!);
  assert.equal(activateTab(away, other, agent).focusedGroupId, other, 'a click on its tab focuses its pane');
  assert.ok(groupOfTab(prune(opened, new Set(['a', 'b', agent])), agent), 'kept while its app lists it');
  assert.equal(groupOfTab(prune(opened, new Set(['a', 'b'])), agent), null, 'gone when its app no longer lists it');
});

test('a terminal tab becomes its agent\'s chat in its place (Orca\'s "Continue in chat"); a copy elsewhere gives way', () => {
  const panes = twoPanes();
  const focused = panes.focusedGroupId!;
  const other = Object.keys(panes.groups).find((id) => id !== focused)!;
  const term = terminalTabId('orca', 'term_9');
  const agent = agentTabId('orca', 'term_9');
  const before = openTerminal(panes, term);
  const order = before.groups[focused].tabOrder;
  const after = replaceTab(before, term, agent);
  assert.deepEqual(after.groups[focused].tabOrder, order.map((id) => (id === term ? agent : id)));
  assert.equal(after.groups[focused].activeTabId, agent);
  assert.equal(groupOfTab(after, term), null);
  assert.deepEqual(after.layout, before.layout);
  const twice = openChatIn(before, other, agent);
  const moved = replaceTab(twice, term, agent);
  assert.equal(groupOfTab(moved, agent), focused);
  assert.equal(Object.values(moved.groups).flatMap((g) => g.tabOrder).filter((id) => id === agent).length, 1);
  assert.equal(replaceTab(before, 'missing', agent), before);
});

test('Fire on top of a drag: a pinned file stays pinned in the pane it lands in, and never takes focus', () => {
  const file = fileTabId('a', '/w/notes.md');
  let state = openChat(openChat(EMPTY_SPLIT, 'a'), 'b');
  const left = state.focusedGroupId!;
  state = dropTab(state, drag('b', left), { groupId: left, zone: 'right' });
  const right = state.focusedGroupId!;
  state = activateTab(state, left, 'a');
  state = openFileBeside(state, file, left);
  const from = groupOfTab(state, file)!;
  assert.equal(from, right, 'Orca opens it in the neighbouring pane');
  state = toggleFilePin(state, file);
  const moved = dropTab(state, drag(file, from), { groupId: left, zone: 'center', insert: { tabId: 'a', side: 'right' } });
  assert.deepEqual(moved.groups[left]!.tabOrder, ['a', file]);
  assert.deepEqual(moved.groups[left]!.pinnedFileIds, [file]);
  assert.equal(moved.groups[right]!.pinnedFileIds?.length ?? 0, 0);
  assert.equal(moved.focusedGroupId, state.focusedGroupId, 'focus stays where it was');
  const reordered = dropTab(moved, drag(file, left), { groupId: left, zone: 'center', insert: { tabId: 'a', side: 'left' } });
  assert.deepEqual(reordered.groups[left]!.tabOrder, [file, 'a']);
  assert.deepEqual(reordered.groups[left]!.pinnedFileIds, [file], 'a reorder keeps the pin');
});

test("a drop on an edge makes a new pane even for a pane's only tab (Orca's shipped dropUnifiedTab)", () => {
  const state = twoPanes();
  const right = groupOfTab(state, 'b')!;
  const left = groupOfTab(state, 'a')!;
  const next = dropTab(state, drag('b', right), { groupId: left, zone: 'down' });
  const made = groupOfTab(next, 'b')!;
  assert.notEqual(made, right);
  assert.equal(next.groups[right], undefined);
  assert.equal(next.focusedGroupId, made);
  assert.deepEqual(next.layout, { type: 'split', direction: 'vertical', first: { type: 'leaf', groupId: left }, second: { type: 'leaf', groupId: made }, ratio: 0.5 });
});
