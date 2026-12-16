import assert from 'node:assert/strict';
import test from 'node:test';
import { DELETION_PREFERENCES_KEY, asksBeforeAction, readDeletionPreferences, saveDeletionPreference } from '../src/deletion-preferences';

test('all three deletions ask by default and malformed values preserve the default', () => {
  assert.deepEqual(readDeletionPreferences({ getItem: () => '{"workspace":null,"automation":"false","artifact":0}' }),
    { workspace: true, automation: true, artifact: true });
  for (const cmd of ['workspaces.remove', 'automations.delete', 'artifacts.delete']) {
    assert.equal(asksBeforeAction(cmd, { getItem: () => null }), true);
  }
});

test('switches persist independently and apply to all mapped actions', () => {
  const values = new Map<string, string>();
  const storage = { getItem: (key: string) => values.get(key) ?? null, setItem: values.set.bind(values) };
  saveDeletionPreference('automation', false, storage);
  for (const cmd of ['automations.delete', 'automations.remove', 'automations.nod.delete']) {
    assert.equal(asksBeforeAction(cmd, storage), false);
  }
  assert.equal(asksBeforeAction('workspaces.remove', storage), true);
  assert.equal(asksBeforeAction('artifacts.delete', storage), true);
  saveDeletionPreference('workspace', false, storage);
  saveDeletionPreference('artifact', false, storage);
  assert.deepEqual(JSON.parse(values.get(DELETION_PREFERENCES_KEY)!), { workspace: false, automation: false, artifact: false });
  for (const cmd of ['workspaces.remove', 'worktree.rm', 'folderWorkspace.delete', 'artifacts.delete']) {
    assert.equal(asksBeforeAction(cmd, storage), false);
  }
  for (const cmd of ['worktree.forceDeleteBranch', 'projects.remove', 'automations.runNow', 'artifacts.unshare']) {
    assert.equal(asksBeforeAction(cmd, storage), true);
  }
});
