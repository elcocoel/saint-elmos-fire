// A phone shows one pane, the focused one. A file a finger opens there (a link in the chat, a row of the Explorer, a
// link inside a file) opens in that pane, in front: beside it is out of sight. And the one pane is the one the window's
// focus is in, whatever it shows: a file in front is not a focused chat, yet it is the pane to show.
// Before: a tap on a file link showed nothing (the file opened in a pane a phone never draws), and a file in front of
// a split drew every pane, crushed side by side.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const saved = new Map<string, string>();
(globalThis as Record<string, unknown>).window = {
  localStorage: {
    getItem: (key: string) => saved.get(key) ?? null,
    setItem: (key: string, value: string) => void saved.set(key, value),
    removeItem: (key: string) => void saved.delete(key),
  },
};

const { EMPTY_SPLIT, closeTab, connectedTab, fileTabId, groupOfTab, leafIds, openChat, openFileBeside, openFileInView, openPreview } =
  await import('../src/orca/store/split-model.ts');
const { useSplitStore, setOnePane } = await import('../src/orca/store/split-store.ts');

const CHAT = 'codex_00000000_0000_0000_0000_0000000phone';
const README = fileTabId(CHAT, '/ws/README.md');
const APP = fileTabId(CHAT, '/ws/src/app.ts');
const read = (path: string) => readFileSync(new URL(`../../../${path}`, import.meta.url), 'utf8');

test('in one pane a file opens in the focused pane, in front; the layout and the focus stay, and closing it shows the chat', () => {
  const chat = openChat(EMPTY_SPLIT, CHAT);
  const pane = chat.focusedGroupId!;
  const open = openFileInView(chat, README);
  assert.deepEqual(leafIds(open.layout), [pane], 'no pane beside');
  assert.deepEqual(open.groups[pane]!.tabOrder, [CHAT, README]);
  assert.equal(open.groups[pane]!.activeTabId, README, 'the file is in front');
  assert.equal(open.focusedGroupId, pane);
  assert.equal(connectedTab(open), CHAT, 'the voice stays with the chat');
  assert.equal(openFileInView(open, README), open, 'already in front: nothing changes');
  assert.equal(closeTab(open, README).groups[pane]!.activeTabId, CHAT, 'its close gives the chat back');
});

test('a view of the file in a pane out of sight comes over to the pane in view, and that pane closes when it held nothing else', () => {
  const chat = openChat(EMPTY_SPLIT, CHAT);
  const pane = chat.focusedGroupId!;
  const beside = openFileBeside(chat, README, pane); // as a desktop left it: the file in a pane of its own
  assert.equal(leafIds(beside.layout).length, 2);
  assert.notEqual(groupOfTab(beside, README), pane);
  const open = openFileInView(beside, README);
  assert.equal(groupOfTab(open, README), pane);
  assert.equal(open.groups[pane]!.activeTabId, README);
  assert.deepEqual(leafIds(open.layout), [pane], 'the emptied pane left the layout');
  assert.equal(open.focusedGroupId, pane);
  // with another file left in that pane, the pane stays and keeps it
  const two = openFileBeside(beside, APP, pane);
  const moved = openFileInView(two, README);
  assert.equal(groupOfTab(moved, README), pane);
  assert.notEqual(groupOfTab(moved, APP), pane);
  assert.equal(moved.focusedGroupId, pane);
});

test('a preview in the one pane replaces the preview before it, so one close gives the chat back', () => {
  const chat = openChat(EMPTY_SPLIT, CHAT);
  const pane = chat.focusedGroupId!;
  const first = openPreview(chat, README, pane, 'view');
  const next = openPreview(first, APP, pane, 'view');
  assert.deepEqual(next.groups[pane]!.tabOrder, [CHAT, APP]);
  assert.equal(next.groups[pane]!.previewFileId, APP);
  assert.deepEqual(leafIds(next.layout), [pane]);
});

test('the store, told the window shows one pane, opens every file in it; told otherwise, beside as before', () => {
  const s = () => useSplitStore.getState();
  s().openChat(CHAT);
  const pane = s().focusedGroupId!;
  setOnePane(true);
  s().openFile(README, pane); // a link in the chat
  assert.deepEqual(leafIds(s().layout), [pane]);
  assert.equal(s().groups[pane]!.activeTabId, README);
  s().openFileInPane(APP, pane); // a link inside the file, the Explorer's row
  assert.equal(s().groups[pane]!.activeTabId, APP);
  s().closeTab(README); s().closeTab(APP);
  s().openPreview(README, pane); // the same with previews on
  assert.deepEqual(leafIds(s().layout), [pane]);
  assert.equal(s().groups[pane]!.activeTabId, README);
  s().closeTab(README);
  assert.equal(s().groups[pane]!.activeTabId, CHAT);
  setOnePane(false);
  s().openFile(README, pane);
  assert.equal(leafIds(s().layout).length, 2, 'a desktop opens it beside the chat, as ever');
  assert.equal(s().groups[pane]!.activeTabId, CHAT);
});

test('the one pane a phone shows is the pane in view, not the pane with a focused chat; the floor says which and tells the store', () => {
  const css = read('packages/side-pane/src/shell.css');
  const rule = css.split('\n').find((line) => line.startsWith(':root[data-phone] .fm-main div:has(> .tab-group-split-resize-handle):has('));
  assert.ok(rule, 'the rule that hides the panes out of view');
  assert.match(rule!, /:has\(\[data-tab-group-id\]\[data-in-view\]\) > div:not\(\.tab-group-split-resize-handle\):not\(:has\(\[data-tab-group-id\]\[data-in-view\]\)\) \{ display: none; \}/);
  assert.doesNotMatch(rule!, /data-focused/, 'a file in front has no focused chat');
  const panel = read('packages/transcript/src/orca/components/tab-group/TabGroupPanel.tsx');
  assert.match(panel, /data-in-view=\{inView \? '' : undefined\}/);
  assert.match(panel, /const inView = useContext\(PaneInViewContext\)/);
  const floor = read('packages/fire-floor/src/CompanionFloor.tsx');
  assert.match(floor, /<PaneInViewContext\.Provider key=\{groupId\} value=\{inFocus && groupId === layout\.focusedGroupId\}>/);
  assert.match(floor, /useLayoutEffect\(\(\) => \{ setOnePane\(phone\); return \(\) => setOnePane\(false\); \}, \[phone\]\)/);
});
