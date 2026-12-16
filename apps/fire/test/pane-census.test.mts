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
    ['done', 'left', 'worktree', 'done', 'done', false],
    ['failed', 'left', 'worktree', 'attention', 'failed', false],
  ]);
  assert.ok(cards.every(card => card.id !== card.chat && card.id !== card.pane));
  assert.notEqual(paneCensus(state, new Map(chats.map(row => [row.sessionId, row])), 'orca', 'window-b')[1]?.ref.id, cards[0]?.id);
});
