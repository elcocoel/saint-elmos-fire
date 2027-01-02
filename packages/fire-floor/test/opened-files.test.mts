// Files opened with Fire from outside it (opened-files.ts): what the page takes from the app, and the tab a file is already in.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileTabId } from '@elmo/transcript/orca/store/split-model';
import { workspaceFileOwner } from '@elmo/files/files-api';
import { openTabOf, takeOpenedFiles } from '../src/opened-files.ts';

const shell = (paths: unknown, capabilities = ['files.opened']) => ({ capabilities, send: async () => ({ paths }) });

test('the page takes the waiting paths, Windows\' as it writes them; an older app or a browser has none', async () => {
  assert.deepEqual(await takeOpenedFiles(shell(['/work/Mes notes/é t é.md', 'C:\\work\\My notes.md', '\\\\nas\\b\\c.pdf'])),
    ['/work/Mes notes/é t é.md', 'C:/work/My notes.md', '//nas/b/c.pdf']);
  assert.deepEqual(await takeOpenedFiles(shell(['/a.md'], [])), []);
  assert.deepEqual(await takeOpenedFiles(shell(null)), []);
  assert.deepEqual(await takeOpenedFiles(undefined), []);
});

test('a file already open is found, whoever opened it; one on another computer is another file', () => {
  const owner = workspaceFileOwner('w1');
  const folderOf = (id: string) => (id === owner ? '/work/site' : id === 'far' ? null : '');
  const tabs = ['chat', fileTabId('far', '/work/site/a.md'), fileTabId(owner, 'docs/b.md'), fileTabId('chat', '/x/c.md'), fileTabId('', '/x/e\u0301.md')];
  assert.equal(openTabOf('/work/site/docs/b.md', tabs, folderOf), tabs[2]);
  assert.equal(openTabOf('/x/c.md', tabs, folderOf), tabs[3]);
  assert.equal(openTabOf('/x/\u00e9.md', tabs, folderOf), tabs[4]);
  assert.equal(openTabOf('/work/site/a.md', tabs, folderOf), undefined);
});
