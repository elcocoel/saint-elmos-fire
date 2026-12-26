// A bot opens in its own pane, as Orca's bot page swaps the centre, scoped to one pane
// (packages/transcript/src/orca/store/bot-space.ts through split-model.ts).
import test from 'node:test';
import assert from 'node:assert/strict';
import { EMPTY_SPLIT, newGroupId, openChat, openChatIn, prune, removeTabOf, leafIds, validSplit, type SplitState } from '../src/orca/store/split-model.ts';
import { botPaneOf, openBot, syncBotPanes, type BotLookup, type BotOfTab, type BotPaneGroup } from '../src/orca/store/bot-space.ts';

const SCOUT: BotOfTab = { bot: 'scout', home: 'scout-home', open: ['scout-home', 'scout-side'] };
const LEDGER: BotOfTab = { bot: 'ledger', home: 'ledger-home', open: ['ledger-home'] };
const lookup: BotLookup = (tab) => (tab.startsWith('scout') ? SCOUT : tab.startsWith('ledger') ? LEDGER : null);
const group = (state: SplitState, id: string | null) => state.groups[id ?? ''] as BotPaneGroup;
const focused = (state: SplitState) => group(state, state.focusedGroupId);

test('a bot in an empty window opens in one pane: Home first, its side chats as tabs, on the chat asked for', () => {
  const state = openChat(EMPTY_SPLIT, 'scout-side', lookup);
  assert.deepEqual(focused(state).tabOrder, ['scout-home', 'scout-side']);
  assert.equal(focused(state).activeTabId, 'scout-side');
  assert.equal(focused(state).bot, 'scout');
});

test('with one pane open the bot takes it, as Orca swaps the centre, and what it showed comes back', () => {
  let state = openChat(EMPTY_SPLIT, 'project-a', lookup);
  state = openChat(state, 'project-b', lookup);
  state = openChat(state, 'scout-home', lookup);
  assert.equal(leafIds(state.layout).length, 1);
  assert.deepEqual(focused(state).tabOrder, ['scout-home', 'scout-side']);
  state = openChat(state, 'project-c', lookup); // an ordinary chat never joins a bot's pane
  assert.equal(focused(state).bot, undefined);
  assert.deepEqual(focused(state).tabOrder, ['project-a', 'project-b', 'project-c']);
  state = openBot(state, SCOUT, removeTabOf, newGroupId); // the bot again: its last chat is remembered
  assert.equal(focused(state).activeTabId, 'scout-home');
  assert.deepEqual(focused(state).tabOrder, ['scout-home', 'scout-side']);
});

test("a bot's pane already in the layout takes focus; the rest of the layout stays", () => {
  let state = openChat(EMPTY_SPLIT, 'project-a', lookup);
  const projectPane = state.focusedGroupId!;
  state = openChat(state, 'scout-side', lookup);
  const scoutPane = state.focusedGroupId!;
  state = { ...state, focusedGroupId: projectPane };
  state = openChat(state, 'scout-home', lookup);
  assert.equal(state.focusedGroupId, scoutPane);
  assert.equal(focused(state).activeTabId, 'scout-home');
  assert.equal(openBot(state, SCOUT, removeTabOf, newGroupId).focusedGroupId, scoutPane);
});

test('another bot in the same pane: each keeps its own tabs and last chat', () => {
  let state = openChat(EMPTY_SPLIT, 'scout-side', lookup);
  state = openChat(state, 'ledger-home', lookup);
  assert.deepEqual(focused(state).tabOrder, ['ledger-home']);
  assert.equal(botPaneOf(state, 'scout'), null);
  state = openBot(state, SCOUT, removeTabOf, newGroupId);
  assert.deepEqual(focused(state).tabOrder, ['scout-home', 'scout-side']);
  assert.equal(focused(state).activeTabId, 'scout-side'); // where it was left
});

test("an ordinary chat goes to another pane when there is one, never into the bot's", () => {
  const twoPanes: SplitState = {
    groups: {
      p: { id: 'p', tabOrder: ['project-a'], activeTabId: 'project-a', recentTabIds: ['project-a'] },
      s: { id: 's', tabOrder: ['scout-home', 'scout-side'], activeTabId: 'scout-home', recentTabIds: ['scout-home'], bot: 'scout' } as BotPaneGroup,
    },
    layout: { type: 'split', direction: 'horizontal', ratio: 0.5, first: { type: 'leaf', groupId: 'p' }, second: { type: 'leaf', groupId: 's' } },
    focusedGroupId: 's',
  };
  let state = openChat(twoPanes, 'project-b', lookup);
  assert.equal(state.focusedGroupId, 'p');
  assert.deepEqual(group(state, 'p').tabOrder, ['project-a', 'project-b']);
  assert.deepEqual(group(state, 's').tabOrder, ['scout-home', 'scout-side']);
  state = openChatIn(state, 'p', 'scout-new', lookup); // a bot chat aimed at another pane goes to the bot's
  assert.equal(state.focusedGroupId, 's');
  assert.deepEqual(group(state, 's').tabOrder, ['scout-home', 'scout-side', 'scout-new']);
});

test("a chat Orca opens for the bot joins its pane, and Home stays first", () => {
  let state = openChat(EMPTY_SPLIT, 'scout-side', lookup);
  state = { ...state, groups: { ...state.groups, [state.focusedGroupId!]: { ...focused(state), tabOrder: ['scout-side', 'scout-home'] } } };
  state = syncBotPanes(state, new Map([['scout', { ...SCOUT, open: ['scout-home', 'scout-side', 'scout-new'] }]]));
  assert.deepEqual(focused(state).tabOrder, ['scout-home', 'scout-side', 'scout-new']);
  assert.equal(syncBotPanes(state, new Map([['scout', { ...SCOUT, open: ['scout-home', 'scout-side', 'scout-new'] }]])), state);
});

test('without a lookup the panes work as before', () => {
  const state = openChat(openChat(EMPTY_SPLIT, 'scout-home'), 'project-a');
  assert.deepEqual(focused(state).tabOrder, ['scout-home', 'project-a']);
});

test("a bot's pane that has tabs has one selected, however its tabs came back", () => {
  const facts = (open: string[]) => new Map([['scout', { ...SCOUT, open }]]);
  const all = ['scout-home', 'scout-side', 'scout-new'];
  const shown = syncBotPanes(openChat(EMPTY_SPLIT, 'scout-side', lookup), facts(all));

  // Emptied by a tree that lists none of its chats, and filled by the next one.
  const emptied = prune(shown, new Set());
  assert.deepEqual([focused(emptied).tabOrder, focused(emptied).activeTabId], [[], null]);
  assert.equal(syncBotPanes(emptied, facts([])), emptied, 'an empty pane stays empty');
  assert.equal(focused(syncBotPanes(emptied, facts(all))).activeTabId, 'scout-side', 'the last one it had');
  assert.equal(focused(syncBotPanes(emptied, facts(['scout-home', 'scout-new']))).activeTabId, 'scout-home', 'gone: Home');
  assert.equal(focused(syncBotPanes(emptied, facts(['scout-new']))).activeTabId, 'scout-new', 'no Home: the first');

  // Saved without one, by a build before this.
  const saved = (group: Partial<BotPaneGroup>) => validSplit(JSON.parse(JSON.stringify({ ...shown,
    groups: { [shown.focusedGroupId!]: { ...focused(shown), activeTabId: null, recentTabIds: [], ...group } } })))!;
  assert.equal(focused(syncBotPanes(saved({}), facts(all))).activeTabId, 'scout-home');
  assert.equal(focused(syncBotPanes(saved({ recentTabIds: ['scout-home', 'scout-new', 'gone'] }), facts(all))).activeTabId, 'scout-new');
  assert.equal(focused(syncBotPanes(saved({ activeTabId: 'gone' }), facts(all))).activeTabId, 'scout-home');
  assert.equal(syncBotPanes(shown, facts(all)), shown, 'a pane with one selected is left as it is');
});
