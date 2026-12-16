import assert from 'node:assert/strict';
import test from 'node:test';
import type { PlacedChat } from '@elmo/orca-client/orca-tree';
import type { SplitState } from '@elmo/transcript/orca/store/split-model';
import { continuityRecord, installContinuity, type ContinuityShow } from '@elmo/fire-floor/continuity';

const state: SplitState = {
  layout: { type: 'split', direction: 'horizontal', ratio: 0.5,
    first: { type: 'leaf', groupId: 'left' }, second: { type: 'leaf', groupId: 'right' } } as SplitState['layout'],
  focusedGroupId: 'right',
  groups: {
    left: { id: 'left', tabOrder: ['a', 'file:/tmp/x.md'], activeTabId: 'a', recentTabIds: [] },
    right: { id: 'right', tabOrder: ['b', 'c'], activeTabId: 'c', recentTabIds: [] },
  },
};
function chat(sessionId: string, workspace: string): PlacedChat {
  return {
    sessionId, title: sessionId, agent: 'codex', state: 'idle', outcome: null, lastActiveAt: 1, selectable: true, background: false,
    project: { id: 'p', name: 'P', workspaces: [], lastActiveAt: 0 },
    workspace: { id: `repo::${workspace}`, name: workspace, path: workspace, chats: [], lastActivityAt: 0, pinned: false,
      unread: false, unregistered: false, status: null }, parents: [],
  };
}
const chats = new Map([chat('a', '/w/one'), chat('b', '/w/two'), chat('c', '/w/two')].map(row => [row.sessionId, row]));

test('the record: the focused pane\'s chat, every pane\'s chats in order, files left out, each with its app and folder', () => {
  const record = continuityRecord(state, chats, 'orca');
  assert.deepEqual(record.focused, { app: 'orca', chat: 'c', workspace: 'repo::/w/two', folder: '/w/two' });
  assert.deepEqual(record.open.map(row => [row.chat, row.pane, row.workspace]),
    [['a', 'left', 'repo::/w/one'], ['b', 'right', 'repo::/w/two'], ['c', 'right', 'repo::/w/two']]);
  assert.equal(record.panes.focusedGroupId, 'right');
});

function fakeWindow() {
  const handlers = new Map<string, () => void>();
  const target = {
    visibilityState: 'visible' as DocumentVisibilityState,
    addEventListener: (name: string, fn: () => void) => { handlers.set(name, fn); },
    removeEventListener: (name: string) => { handlers.delete(name); },
  };
  return { target, fire: (name: string) => handlers.get(name)?.(), handlers };
}

test('only the switch moments call the engine: one leave per departure, one read per return', async () => {
  const win = fakeWindow(); const doc = fakeWindow();
  const calls: string[] = [];
  const shown: ContinuityShow[] = [];
  const fetcher = (async (url: string) => {
    calls.push(String(url));
    return { ok: true, json: async () => ({ show: url.endsWith('return') ? { app: 'orca', chat: 'a' } : null }) };
  }) as unknown as typeof fetch;
  const remove = installContinuity({ record: () => continuityRecord(state, chats, 'orca'), show: row => shown.push(row),
    fetcher, win: win.target as never, doc: doc.target as never, beacon: () => { calls.push('beacon'); return true; } });
  win.fire('focus'); // not away: nothing to read
  win.fire('blur');
  doc.target.visibilityState = 'hidden'; doc.fire('visibilitychange'); // the same departure
  doc.target.visibilityState = 'visible'; doc.fire('visibilitychange');
  win.fire('focus'); // the same return
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.deepEqual(calls, ['/api/continuity/leave', '/api/continuity/return']);
  assert.deepEqual(shown, [{ app: 'orca', chat: 'a' }]);
  win.fire('pagehide');
  assert.equal(calls.at(-1), 'beacon');
  remove();
  assert.equal(win.handlers.size + doc.handlers.size, 0);
});
