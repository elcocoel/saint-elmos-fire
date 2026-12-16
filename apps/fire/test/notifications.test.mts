import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addressNotice, notificationLocations } from '@elmo/fire-floor/notifications/locations';
import type { OrcaTree } from '@elmo/orca-client/orca-tree';
import { defaults, deliveries, noticeBody, type Notice } from '@elmo/fire-floor/notifications/rules';

const notice: Notice = { id: 'one', home: 'codex', chat: 'chat', kind: 'finished', at: 1, hidden: false };
const background = { focused: false, inView: false };
const all = { system: true, sound: true, voice: true, marks: true };
const none = { system: false, sound: false, voice: false, marks: false };

test('background completion, prompt and error reach enabled channels', () => {
  for (const kind of ['finished', 'needsInput', 'error'] as const) {
    assert.deepEqual(deliveries({ ...defaults, voice: true }, { ...notice, kind }, background), all);
  }
});

test('focused suppression keeps unread marks for a different chat', () => {
  assert.deepEqual(deliveries({ ...defaults, voice: true }, notice, { focused: true, inView: false }),
    { ...none, marks: true });
  assert.deepEqual(deliveries(defaults, notice, { focused: true, inView: true }), none);
  assert.deepEqual(deliveries({ ...defaults, voice: true, suppressFocused: false }, notice,
    { focused: false, inView: true }), all);
});

test('visible chats, hidden workspaces, muted apps and disabled events observe their switches', () => {
  const prefs = { ...defaults, voice: true, suppressFocused: false };
  assert.deepEqual(deliveries(prefs, notice, { focused: true, inView: true }), none);
  assert.deepEqual(deliveries(prefs, { ...notice, hidden: true }, background), none);
  assert.deepEqual(deliveries({ ...prefs, apps: { codex: false } }, notice, background), none);
  assert.deepEqual(deliveries({ ...prefs, finished: false }, notice, background), none);
  assert.deepEqual(deliveries(prefs, { ...notice, kind: 'terminalBell' }, background), none);
});

test('test uses enabled delivery channels even with Fire focused', () => {
  assert.deepEqual(deliveries({ ...defaults, voice: true, finished: false },
    { ...notice, kind: 'test' }, { focused: true, inView: true }), { ...all, marks: false });
  assert.deepEqual(deliveries({ ...defaults, enabled: false }, { ...notice, kind: 'test' }, background), none);
});

test('muting a machine suppresses only its notices and leaves the confirmed test available', () => {
  const prefs = { ...defaults, hosts: { 'remote-1': false } };
  assert.deepEqual(deliveries(prefs, { ...notice, host: 'remote-1' }, background), none);
  assert.deepEqual(deliveries(prefs, { ...notice, host: 'remote-2' }, background), all);
  assert.deepEqual(deliveries(prefs, { ...notice, kind: 'test', host: 'remote-1' }, background), { ...all, marks: false });
  assert.deepEqual(deliveries({ ...prefs, hosts: { local: false } }, notice, background), none);
});


test('paired machine mutes nested completion and bell without silencing direct SSH or local', () => {
  const prefs = { ...defaults, terminalBell: true, hosts: { 'runtime:paired': false } };
  assert.deepEqual(deliveries(prefs, { ...notice, host: 'nested:paired/target' }, background), none);
  assert.deepEqual(deliveries(prefs, { ...notice, host: 'nested:paired/target', kind: 'terminalBell' }, background), none);
  assert.deepEqual(deliveries(prefs, { ...notice, host: 'ssh:target' }, background), all);
  assert.deepEqual(deliveries(prefs, { ...notice, host: 'local' }, background), all);
});

test('the same Fire sidebar filter addresses both a chat and a workspace event', () => {
  const tree: OrcaTree = { capturedAt: 0, selected: null, projects: [
    { id: 'git', name: 'Git', lastActiveAt: 0, workspaces: [
      { id: 'worktree', name: 'main', defaultBranch: true, status: null, lastActivityAt: 0,
        unread: false, pinned: false, unregistered: false, machine: 'local', chats: [
          { sessionId: 'chat', title: 'Task', agent: 'codex', state: 'done', background: false,
            outcome: null, lastActiveAt: null, selectable: true },
        ] },
    ] },
  ] };
  const locations = notificationLocations({ orca: tree, codex: tree }, { orca: { hideDefaultBranchWorkspace: true } }, false, undefined);
  assert.equal(addressNotice({ ...notice, home: 'orca' }, locations).hidden, true);
  const bell = addressNotice({ ...notice, home: 'orca', chat: undefined, workspace: 'worktree', kind: 'terminalBell' }, locations);
  assert.equal(bell.hidden, true);
  const prefs = { ...defaults, terminalBell: true };
  assert.deepEqual(deliveries(prefs, bell, background), none);
  assert.equal(deliveries({ ...prefs, notifyHidden: true }, bell, background).system, true);
  assert.equal(addressNotice(notice, locations).hidden, false);
});

test("an Orca chat's needs-input names its question in Orca's words; otherwise the body is the chat's title", () => {
  const base: Notice = { id: 'one', home: 'orca', kind: 'needsInput', at: 0, hidden: false, chat: 'chat' };
  assert.equal(noticeBody({ ...base, question: 'Should I update **config.ts** or keep `legacy_mode`?', agent: 'claude' }, 'Ship round'),
    'Should I update config.ts or keep legacy_mode?');
  assert.equal(noticeBody({ ...base, question: '---', agent: 'claude' }, 'Ship round'), 'Claude needs input.');
  assert.equal(noticeBody(base, 'Ship round'), 'Ship round');
  assert.equal(noticeBody({ ...base, kind: 'finished', question: 'stale?' }, 'Ship round'), 'Ship round');
  assert.equal(noticeBody({ ...base, title: 'Build' }, undefined), 'Build');
});
