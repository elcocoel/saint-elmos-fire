import assert from 'node:assert/strict';
import test from 'node:test';
import type { TreeWorkspace } from '@elmo/orca-client/orca-tree';
import { externalWorktreeVisible, type WorktreeVisibility } from '../src/workspace-preferences';

const visibility: WorktreeVisibility = {
  external: 'hide',
  customSources: [{ id: 'docs', rootPath: '/scratch/work' }, { id: 'remote', rootPath: 'D:\\Work' }],
  sourcePreferences: { builtIn: { claude: 'show', gsd: 'hide' }, custom: { docs: 'show', remote: 'show' } },
};

function external(path: string): TreeWorkspace {
  return { id: path, path, name: path, status: null, lastActivityAt: null, unread: false, pinned: false,
    unregistered: false, hiddenInOrca: true, chats: [] };
}

test('worktree defaults apply by source, with component boundaries and Windows path casing', () => {
  assert.equal(externalWorktreeVisible(external('/scratch/project/.claude/worktrees/next'), visibility), true);
  assert.equal(externalWorktreeVisible(external('/scratch/project/.gsd-workspaces/next'), visibility), false);
  assert.equal(externalWorktreeVisible(external('/scratch/work/docs'), visibility), true);
  assert.equal(externalWorktreeVisible(external('/scratch/workshop/docs'), visibility), false);
  assert.equal(externalWorktreeVisible(external('d:\\work\\docs'), visibility), true);
  assert.equal(externalWorktreeVisible(external('/scratch/other'), visibility), false);
  assert.equal(externalWorktreeVisible({...external('/scratch/other'), hiddenInOrca: false}, visibility), true);
  assert.equal(externalWorktreeVisible({...external('/scratch/project/.gsd-workspaces/owned'), hiddenInOrca: false}, visibility), true);
});

test('sources distinguish POSIX, drive and UNC roots, and keep literal POSIX backslashes', () => {
  const settings: WorktreeVisibility = {
    external: 'show',
    customSources: [
      { id: 'posix', rootPath: '/' }, { id: 'drive', rootPath: 'D:/Projects' },
      { id: 'share', rootPath: '\\\\SERVER\\Share\\trees' }, { id: 'literal', rootPath: '/scratch/a\\b' },
      { id: 'case', rootPath: '/scratch/Exact' },
    ],
    sourcePreferences: { builtIn: {}, custom: { posix: 'hide', drive: 'hide', share: 'hide', literal: 'show', case: 'show' } },
  };
  assert.equal(externalWorktreeVisible(external('/scratch/worktree'), settings), false);
  assert.equal(externalWorktreeVisible(external('C:/scratch/worktree'), settings), true);
  assert.equal(externalWorktreeVisible(external('d:\\projects\\active'), settings), false);
  assert.equal(externalWorktreeVisible(external('D:/ProjectsElsewhere/active'), settings), true);
  assert.equal(externalWorktreeVisible(external('//server/share/trees/a'), settings), false);
  assert.equal(externalWorktreeVisible(external('\\\\server\\ShareElsewhere\\trees\\a'), settings), true);
  assert.equal(externalWorktreeVisible(external('/SERVER/Share/trees/a'), { ...settings, customSources: settings.customSources.slice(2) }), true);
  assert.equal(externalWorktreeVisible(external('/scratch/a\\b/w'), settings), true);
  assert.equal(externalWorktreeVisible(external('/scratch/a/b/w'), settings), false);
  assert.equal(externalWorktreeVisible(external('/scratch/Exact/w'), settings), true);
  assert.equal(externalWorktreeVisible(external('/scratch/exact/w'), settings), false);
});
