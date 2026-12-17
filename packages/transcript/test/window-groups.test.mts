// Orca's windows as groups in Fire's one window (window-groups.ts over packages/orca-windows, Orca 1.4.310's window
// ownership): one workspace in one group, Open Beside, focus, replace in the focused group, Move Back, a bot as a group,
// a gone workspace, and the groups read back after a restart.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MAIN_GROUP,
  ONE_GROUP,
  claimIn,
  dropGone,
  focusGroup,
  groupKeys,
  groupOf,
  moveBack,
  moveGroup,
  closeEmpty,
  openBeside,
  openIn,
  pressIn,
  reclaimBots,
  setGroupsRatio,
  validWindowGroups,
  workspaceIn,
  type GroupClaim,
  type WindowGroups,
} from '../src/orca/store/window-groups.ts';

const MAIN: GroupClaim = { kind: 'workspace', workspaceKey: 'repo::/main' };
const MOZ: GroupClaim = { kind: 'workspace', workspaceKey: 'repo::/research' };
const OTHER: GroupClaim = { kind: 'workspace', workspaceKey: 'repo::/other' };
const BOT: GroupClaim = { kind: 'bot', botId: 'bot-1', homeWorkspaceKey: 'folder:bot-home-1' };
const BOT_HOME: GroupClaim = { kind: 'workspace', workspaceKey: 'folder:bot-home-1' };

const three = (): WindowGroups => openBeside(openBeside(openIn(ONE_GROUP, MAIN), MOZ), BOT);

test('an empty main group shows the first workspace opened in place; the next opens beside', () => {
  let groups = openIn(ONE_GROUP, MAIN);
  assert.deepEqual(groupKeys(groups), [MAIN_GROUP]);
  assert.equal(workspaceIn(groups, MAIN_GROUP), 'repo::/main');
  groups = openIn(groups, OTHER);
  assert.deepEqual(groupKeys(groups), [MAIN_GROUP, 'w2']);
  assert.equal(workspaceIn(groups, MAIN_GROUP), 'repo::/main');
  assert.equal(workspaceIn(groups, 'w2'), 'repo::/other');
  assert.equal(openIn(groups, OTHER), groups, 'opening what the focused group shows changes nothing');
});

test('Open Beside adds a group on the right, focused, in equal shares', () => {
  const groups = three();
  assert.deepEqual(groupKeys(groups), [MAIN_GROUP, 'w2', 'w3']);
  assert.equal(groups.focused, 'w3');
  assert.deepEqual(claimIn(groups, 'w2'), MOZ);
  assert.deepEqual(claimIn(groups, 'w3'), BOT);
  assert.equal(groups.layout.type === 'split' && groups.layout.ratio, 1 / 3);
});

test('a workspace sits in one group: opening it, or opening it beside again, focuses the group that shows it', () => {
  let groups = three();
  groups = openIn(groups, MOZ);
  assert.equal(groups.focused, 'w2');
  assert.deepEqual(groupKeys(groups), [MAIN_GROUP, 'w2', 'w3']);
  groups = openBeside(groups, MAIN);
  assert.equal(groups.focused, MAIN_GROUP, "Open Beside on what the main group shows is Orca's Show Window");
  assert.deepEqual(groupKeys(groups), [MAIN_GROUP, 'w2', 'w3']);
});

test('a workspace in no group opens beside; no group is replaced', () => {
  let groups = focusGroup(three(), 'w2');
  groups = openIn(groups, OTHER);
  assert.deepEqual(claimIn(groups, 'w2'), MOZ);
  assert.deepEqual(claimIn(groups, MAIN_GROUP), MAIN);
  assert.deepEqual(claimIn(groups, 'w3'), BOT);
  assert.deepEqual(claimIn(groups, 'w4'), OTHER);
  assert.equal(groups.focused, 'w4');
});

test("a bot opened while a workspace's group is focused opens beside; the workspace's group stays", () => {
  const groups = openIn(openIn(ONE_GROUP, MAIN), BOT);
  assert.deepEqual(claimIn(groups, MAIN_GROUP), MAIN);
  assert.deepEqual(claimIn(groups, 'w2'), BOT);
  assert.equal(groups.focused, 'w2');
});

test("a bot is a group of its own; its home workspace is the bot's layout, in the bot's group", () => {
  const groups = three();
  assert.equal(workspaceIn(groups, 'w3'), 'folder:bot-home-1');
  const home = openIn(focusGroup(groups, MAIN_GROUP), BOT_HOME);
  assert.equal(home.focused, 'w3', "opening the bot's home focuses the bot's group");
  assert.deepEqual(groupKeys(home), [MAIN_GROUP, 'w2', 'w3']);
  const beside = openBeside(openIn(ONE_GROUP, BOT_HOME), BOT);
  assert.deepEqual(groupKeys(beside), [MAIN_GROUP], 'the bot shows where its home does: one layout, one group');
});

test('Move Back closes a group and focus goes to its left', () => {
  let groups = three();
  groups = moveBack(groups, 'w3');
  assert.deepEqual(groupKeys(groups), [MAIN_GROUP, 'w2']);
  assert.equal(groups.focused, 'w2');
  assert.equal(groupOf(groups, BOT), null);
  groups = moveBack(groups, 'w2');
  assert.deepEqual(groups.layout, { type: 'leaf', groupId: MAIN_GROUP });
  assert.equal(groups.focused, MAIN_GROUP);
});

test("Move Back closes the first group too: its neighbour takes its place, and the last group stays", () => {
  const groups = moveBack(openBeside(openIn(ONE_GROUP, BOT), MOZ), MAIN_GROUP);
  assert.deepEqual(groupKeys(groups), [MAIN_GROUP]);
  assert.deepEqual(groups.main, MOZ);
  assert.equal(groupOf(groups, BOT), null, 'the bot opened first is closed');
  // With the focus elsewhere, it stays there.
  const other = moveBack(three(), MAIN_GROUP);
  assert.deepEqual(groupKeys(other), [MAIN_GROUP, 'w3']);
  assert.deepEqual(other.main, MOZ);
  assert.equal(other.focused, 'w3');
  assert.equal(moveBack(groups, MAIN_GROUP), groups, 'the last one has nothing to give its place to');
});

test("a gone workspace's group closes; a gone main workspace leaves the main group empty", () => {
  let groups = three();
  groups = dropGone(groups, (id) => id !== 'repo::/research');
  assert.deepEqual(groupKeys(groups), [MAIN_GROUP, 'w3']);
  groups = dropGone(groups, (id) => id !== 'repo::/main');
  assert.equal(groups.main, null);
  assert.deepEqual(groupKeys(groups), [MAIN_GROUP, 'w3']);
  assert.equal(dropGone(groups, () => true), groups);
});

test('the groups, their order, sizes and focus read back after a restart; what does not fit is left out', () => {
  let groups = setGroupsRatio(focusGroup(three(), 'w2'), '', 0.5);
  const back = validWindowGroups(JSON.parse(JSON.stringify(groups)));
  assert.deepEqual(back, groups);
  assert.equal(validWindowGroups('nonsense'), null);
  const broken = validWindowGroups({ ...JSON.parse(JSON.stringify(groups)), focused: 'w9', layout: { type: 'leaf', groupId: 'x' } })!;
  assert.deepEqual(groupKeys(broken), [MAIN_GROUP, 'w2', 'w3'], 'a layout that does not fit is rebuilt in order');
  assert.equal(broken.focused, MAIN_GROUP);
  groups = { ...groups, main: MOZ };
  assert.deepEqual(groupKeys(validWindowGroups(JSON.parse(JSON.stringify(groups)))!), [MAIN_GROUP, 'w3'],
    'a workspace kept in two groups stays in the main one');
});

test('a group dragged by its name strip moves beside another, keeps its place after a restart, and Open Beside and Move Back keep it', () => {
  let groups = moveGroup(three(), MAIN_GROUP, 'w3', 'right');
  assert.deepEqual(groupKeys(groups), ['w2', 'w3', MAIN_GROUP], 'along the row: the new order, equal shares');
  assert.equal(groups.focused, MAIN_GROUP, 'the moved group takes focus');
  assert.equal(groups.layout.type === 'split' && groups.layout.ratio, 1 / 3);
  assert.deepEqual(validWindowGroups(JSON.parse(JSON.stringify(groups))), groups, 'the main group need not be first');
  assert.equal(moveGroup(groups, 'w2', 'w3', 'left').layout, groups.layout, 'where it already is: nothing moves');
  assert.equal(moveGroup(groups, 'w2', 'w2', 'right'), groups, 'onto itself: nothing');
  assert.equal(moveGroup(groups, 'w9', 'w2', 'right'), groups, 'a group that is not there: nothing');
  groups = moveGroup(groups, 'w3', 'w2', 'down');
  assert.deepEqual(groups.layout, {
    type: 'split', direction: 'horizontal', ratio: 1 / 3,
    first: { type: 'split', direction: 'vertical', ratio: 0.5, first: { type: 'leaf', groupId: 'w2' }, second: { type: 'leaf', groupId: 'w3' } },
    second: { type: 'leaf', groupId: MAIN_GROUP },
  }, 'below another: they stack, the rest stays');
  assert.deepEqual(validWindowGroups(JSON.parse(JSON.stringify(groups))), groups, 'a stack reads back too');
  const opened = openBeside(groups, OTHER);
  assert.deepEqual(groupKeys(opened), ['w2', 'w3', MAIN_GROUP, 'w4'], 'Open Beside: the stack stays, the new group on the right');
  assert.equal(opened.layout.type === 'split' && opened.layout.first, groups.layout);
  const back = moveBack(groups, 'w3');
  assert.deepEqual(back.layout, {
    type: 'split', direction: 'horizontal', ratio: 1 / 3, first: { type: 'leaf', groupId: 'w2' }, second: { type: 'leaf', groupId: MAIN_GROUP },
  }, 'Move Back: the group leaves its place, the rest stays');
});

test('a press on a workspace in the sidebar never replaces a group: it focuses the one showing it, else opens beside', () => {
  let groups = pressIn(ONE_GROUP, MAIN);
  assert.deepEqual(groupKeys(groups), [MAIN_GROUP], 'an empty main group shows it in place');
  assert.equal(workspaceIn(groups, MAIN_GROUP), 'repo::/main');
  groups = pressIn(groups, MOZ);
  assert.deepEqual(groupKeys(groups), [MAIN_GROUP, 'w2'], 'one group showing another: it opens beside');
  assert.equal(workspaceIn(groups, MAIN_GROUP), 'repo::/main', 'the main group keeps its workspace');
  assert.equal(groups.focused, 'w2');
  groups = pressIn(groups, MAIN);
  assert.deepEqual(groupKeys(groups), [MAIN_GROUP, 'w2'], 'shown already: no new group');
  assert.equal(groups.focused, MAIN_GROUP, 'the group showing it takes focus');
  groups = openBeside(groups, BOT);
  assert.equal(groups.focused, 'w3');
  const pressed = pressIn(groups, OTHER);
  assert.deepEqual(claimIn(pressed, 'w3'), BOT, "a bot's group in focus is never replaced");
  assert.deepEqual(groupKeys(pressed), [MAIN_GROUP, 'w2', 'w3', 'w4']);
  assert.equal(workspaceIn(pressed, 'w4'), 'repo::/other');
  assert.equal(pressIn(pressed, BOT_HOME).focused, 'w3', "a bot's home pressed focuses the bot's group");
  assert.deepEqual(validWindowGroups(JSON.parse(JSON.stringify(pressed))), pressed, 'and it all reads back after a restart');
  // The bot's group focused, a chat's row of another workspace pressed: the bot stays.
  const chat = openIn(groups, OTHER);
  assert.deepEqual(claimIn(chat, 'w3'), BOT, "a chat's row of another workspace never replaces the bot's group");
  assert.equal(workspaceIn(chat, 'w4'), 'repo::/other');
});

test('an emptied group closes wherever it sits; the main group in the middle hands over to the group after it', () => {
  const groups = moveGroup(three(), MAIN_GROUP, 'w2', 'right');
  assert.deepEqual(groupKeys(groups), ['w2', MAIN_GROUP, 'w3']);
  const { groups: after, heir } = closeEmpty(groups, MAIN_GROUP);
  assert.equal(heir, 'w3');
  assert.deepEqual(groupKeys(after), ['w2', MAIN_GROUP]);
  assert.deepEqual(after.main, BOT, 'the main group shows what its neighbour showed');
  const side = closeEmpty(groups, 'w2').groups;
  assert.deepEqual(groupKeys(side), [MAIN_GROUP, 'w3'], 'a group on the left closes too, its room to its neighbours');
  assert.equal(closeEmpty(closeEmpty(side, 'w3').groups, MAIN_GROUP).groups.layout.type, 'leaf', 'the last group stays');
});

test("a group restored on a bot's home, before the tree said it is one, is claimed as the bot once the tree does", () => {
  const lookup = (workspace: string): GroupClaim | null => (workspace === BOT_HOME.workspaceKey ? BOT : null);
  // A browser that kept only the shown workspace, as builds before groups did: the main group on the bot's home.
  const restored = openBeside(openIn(ONE_GROUP, BOT_HOME), MOZ);
  assert.deepEqual(claimIn(restored, MAIN_GROUP), BOT_HOME);
  const now = reclaimBots(restored, lookup);
  assert.deepEqual(claimIn(now, MAIN_GROUP), BOT);
  assert.equal(workspaceIn(now, MAIN_GROUP), BOT_HOME.workspaceKey, 'the same layout: nothing moves');
  assert.deepEqual(groupKeys(now), groupKeys(restored));
  assert.equal(now.focused, restored.focused);
  // In a group of its own too; a group already right, or not a bot's, stays as it is.
  const beside = openBeside(openIn(ONE_GROUP, MAIN), BOT_HOME);
  assert.deepEqual(claimIn(reclaimBots(beside, lookup), 'w2'), BOT);
  assert.equal(reclaimBots(now, lookup), now);
  const plain = three();
  assert.equal(reclaimBots(plain, () => null), plain);
});
