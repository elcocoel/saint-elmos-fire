import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TreeProject, TreeWorkspace } from '@elmo/orca-client/orca-tree';
import { browseWorkspaces, groupWorkspaces, moveVisit, recordVisit } from '../src/workspace-sidebar';

function row(id: string, fields: Partial<TreeWorkspace> = {}): TreeWorkspace {
  return { id, name: id, status: 'in-progress', lastActivityAt: null, unread: false,
    pinned: false, unregistered: false, chats: [], ...fields };
}
const child = row('Child', { pinned: true });
const projects: TreeProject[] = [
  { id: 'alpha', name: 'Alpha', repo: 'a', workspaces: [row('Parent', { sleeping: true, children: [child] })], lastActiveAt: 0 },
  { id: 'beta', name: 'Beta', repo: 'b', workspaces: [row('Second')], lastActiveAt: 0 },
];

test('filtered and pinned sections keep each visible workspace once by default', () => {
  const groups = groupWorkspaces(projects, { showSleepingWorkspaces: false, filterRepoIds: ['a'] }, [], false, null);
  assert.deepEqual(groups.map((group) => [group.name, group.workspaces.map((row) => row.id)]), [
    ['Pinned', ['Child']],
  ]);
});

test('explicit search includes sleeping matches that the sidebar filters out', () => {
  assert.deepEqual(browseWorkspaces(projects, 'alpha parent').map((entry) => entry.workspace.id), ['Parent', 'Child']);
});

test('workspace history skips removed rows and drops forward history after a new visit', () => {
  let history = recordVisit(recordVisit(recordVisit(null, 'a'), 'b'), 'c');
  history = moveVisit(history, -1, new Set(['a', 'c']))!;
  assert.equal(history.entries[history.at], 'a');
  assert.deepEqual(recordVisit(history, 'd'), { entries: ['a', 'd'], at: 1 });
});
