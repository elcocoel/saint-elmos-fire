import assert from 'node:assert/strict';
import test from 'node:test';
import type { PlacedChat } from '@elmo/orca-client/orca-tree';
import type { SplitState } from '@elmo/transcript/orca/store/split-model';
import { paneCensus } from '@elmo/fire-floor/pane-census';

const state: SplitState = {
  layout: { type: 'leaf', groupId: 'left' },
  focusedGroupId: 'left',
  groups: {
    left: { id: 'left', tabOrder: ['waiting', 'done', 'failed', 'unknown'], activeTabId: 'waiting', recentTabIds: [] },
    orphan: { id: 'orphan', tabOrder: ['outside'], activeTabId: 'outside', recentTabIds: [] },
  },
};
function chat(sessionId: string, state: PlacedChat['state'], outcome: string | null = null): PlacedChat {
  return {
    sessionId, title: sessionId, agent: 'codex', state, outcome, lastActiveAt: 15, selectable: true, background: false,
    project: { id: 'project', name: 'Project', workspaces: [], lastActiveAt: 0 },
    workspace: { id: 'worktree', name: 'Worktree', chats: [], lastActivityAt: 0, pinned: false,
      unread: false, unregistered: false, status: null }, parents: [],
  };
}

test('only tabs in the current layout become agent cards, including background tabs', () => {
  const chats = [chat('waiting', 'blocked'), chat('done', 'done'), chat('outside', 'working'), chat('failed', 'done', 'failure')];
  const rows = paneCensus(state, new Map(chats.map(row => [row.sessionId, row])), 'orca', 'window-a');
  assert.deepEqual(rows.map(row => row.ref.kind), ['pane', 'paneAgent', 'paneAgent', 'paneAgent']);
  const cards = rows.flatMap(row => 'chat' in row.entity ? [row.entity] : []);
  assert.deepEqual(cards.map(card => [card.chat, card.pane, card.workspace, card.bucket, card.status, card.active]), [
    ['waiting', 'left', 'worktree', 'attention', 'blocked', true],
    ['done', 'left', 'worktree', 'idle', 'done', false],
    ['failed', 'left', 'worktree', 'idle', 'failed', false],
  ]);
  assert.ok(cards.every(card => card.id !== card.chat && card.id !== card.pane));
  assert.notEqual(paneCensus(state, new Map(chats.map(row => [row.sessionId, row])), 'orca', 'window-b')[1]?.ref.id, cards[0]?.id);
});

const unseen = { attention: { id: 'n', kind: 'turnCompleted', at: 15 } } as const;

test('a finished agent waits in Done until it is seen, as in Orca', () => {
  const chats = [chat('waiting', 'working'), chat('done', 'done'), chat('failed', 'done', 'failure')].map(row => ({ ...row, ...unseen }));
  const rows = paneCensus(state, new Map(chats.map(row => [row.sessionId, row])), 'orca', 'window-a');
  assert.deepEqual(rows.flatMap(row => 'chat' in row.entity ? [[row.entity.chat, row.entity.bucket]] : []),
    [['waiting', 'working'], ['done', 'done'], ['failed', 'done']]);
});

test('the page’s own board also lists the agents in no pane that work, wait or finished unseen', () => {
  const chats = [chat('waiting', 'blocked'), chat('outside', 'working'), chat('asks', 'waiting'), chat('quiet', 'idle'), chat('seen', 'done'),
    { ...chat('fresh', 'done'), ...unseen }, { ...chat('terminal', 'working'), selectable: false }];
  const byId = new Map(chats.map(row => [row.sessionId, row]));
  const agents = (everywhere: boolean) => paneCensus(state, byId, 'orca', 'window-a', everywhere)
    .flatMap(row => 'chat' in row.entity ? [row.entity] : []);
  assert.deepEqual(agents(false).map(card => card.chat), ['waiting']);
  assert.deepEqual(agents(true).map(card => [card.chat, card.pane, card.bucket]), [
    ['waiting', 'left', 'attention'], ['outside', null, 'working'], ['asks', null, 'attention'], ['fresh', null, 'done']]);
  assert.equal(new Set(agents(true).map(card => card.id)).size, 4);
});
