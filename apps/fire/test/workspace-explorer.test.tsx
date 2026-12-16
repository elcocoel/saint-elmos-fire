import React from "react";
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { gitMarks } from '@elmo/fire-floor/explorer-data';
import { HOME_SECTION_VIEWS } from '@elmo/fire-floor/orca-rail-views';

test('the Orca Explorer supplies a workspace header and its own search controls', () => {
  const Explorer = HOME_SECTION_VIEWS.orca!.explorer!;
  const html = renderToStaticMarkup(<Explorer
    home={{ id: 'orca', name: 'Orca', state: 'connected', agent: 'codex' }}
    section={{ id: 'explorer', view: 'explorer', label: 'Explorer', icon: 'files' }}
    workspace={{ id: 'workspace', name: 'Tidal Atlas', chats: [], unread: false, pinned: false, unregistered: false, status: null, lastActivityAt: null }}
    onOpenChat={() => {}} onActivateWorkspace={() => {}}
  />);
  for (const label of ['Tidal Atlas', 'Find files', 'Names', 'Contents', 'Collapse All', 'Refresh Explorer', 'More Explorer Actions']) {
    assert.ok(html.includes(label), label);
  }
  assert.ok(!html.includes('Commands'));
});

test('git marks prefer the relevant change and roll up extant changes to ancestor folders', () => {
  const marks = gitMarks([
    { path: 'notes/renamed.md', status: 'renamed' },
    { path: 'notes/removed.md', status: 'deleted' },
    { path: 'notes/day-one/guide.md', status: 'added' },
    { path: 'notes/day-one/guide.md', status: 'modified' },
    { path: 'notes/new.md', status: 'untracked' },
    { path: 'copy.md', status: 'copied' },
    { path: 'only-deleted/old.md', status: 'deleted' },
  ]);
  for (const [path, directory, letter] of [
    ['notes', true, 'M'], ['notes/day-one', true, 'M'], ['notes/day-one/guide.md', false, 'M'],
    ['notes/removed.md', false, 'D'], ['notes/new.md', false, 'U'], ['notes/renamed.md', false, 'R'],
    ['copy.md', false, 'C'], ['only-deleted', true, undefined],
  ] as const) assert.equal(marks(path, directory)?.letter, letter);
});
