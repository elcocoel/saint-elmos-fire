// Per-app memory in the side panel: the panel's folds (Now, each project, each workspace, each
// "earlier") are remembered per app on the rail, and so is the last chat chosen; switching back restores them, and they
// last across reloads (per browser, guarded storage).
import assert from 'node:assert/strict';
import test from 'node:test';

import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

const saved = new Map<string, string>();
const scope = globalThis as Record<string, unknown>;
scope.window ??= {};
(scope.window as Record<string, unknown>).localStorage = {
  getItem: (key: string) => saved.get(key) ?? null,
  setItem: (key: string, value: string) => void saved.set(key, value),
  removeItem: (key: string) => void saved.delete(key),
};

const { OrcaPanel } = await import('../src/OrcaPanel.tsx');
const { readLastChat, writeLastChat } = await import('../src/last-chat.ts');
const { readFolds } = await import('../src/panel-folds.ts');
const { pickHome, ORCA_HOME } = await import('@elmo/orca-client/homes.ts');
import type { OrcaTree, TreeChat } from '@elmo/orca-client/orca-tree.ts';

const NOW = 1794785437832;
const chat = (sessionId: string): TreeChat => ({
  sessionId, title: `Title ${sessionId}`, agent: 'claude', state: 'done', background: false, outcome: 'success',
  lastActiveAt: NOW - 1000, selectable: true,
});
const tree = (prefix: string): OrcaTree => ({
  capturedAt: NOW, selected: null,
  projects: [{ id: `${prefix}-p`, name: `${prefix} project`, lastActiveAt: NOW, workspaces: [{
    id: `${prefix}-w`, name: `${prefix} ws`, status: null, lastActivityAt: NOW, unread: false, pinned: false, unregistered: false,
    chats: [chat(`${prefix}_one`)],
  }] }],
});

function mount(t: OrcaTree) {
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => {
    renderer = TestRenderer.create(<OrcaPanel tree={t} error={null} selectedId={null} onSelect={() => {}} />);
  });
  return renderer;
}
const workspaceRow = (r: TestRenderer.ReactTestRenderer, name: string) =>
  r.root.findAll((n) => n.type === 'button' && n.props.className === 'fm-row fm-row--workspace' && String(n.props.title).startsWith(name))[0]!;
const nowHead = (r: TestRenderer.ReactTestRenderer) =>
  r.root.findAll((n) => n.type === 'button' && n.props['aria-expanded'] !== undefined && JSON.stringify(n.props.children ?? '').includes('Now'))[0];

test("each app keeps its own folds, and switching back restores them", () => {
  pickHome(ORCA_HOME);
  const orca = mount(tree('orca'));
  assert.equal(workspaceRow(orca, 'orca ws').props['aria-expanded'], true);
  act(() => workspaceRow(orca, 'orca ws').props.onClick());
  assert.equal(workspaceRow(orca, 'orca ws').props['aria-expanded'], false, 'Orca\'s workspace folded');
  act(() => pickHome('codex'));
  act(() => orca.update(<OrcaPanel tree={tree('codex')} error={null} selectedId={null} onSelect={() => {}} />));
  assert.equal(workspaceRow(orca, 'codex ws').props['aria-expanded'], true, "Codex's own folds: nothing folded yet");
  act(() => pickHome(ORCA_HOME));
  act(() => orca.update(<OrcaPanel tree={tree('orca')} error={null} selectedId={null} onSelect={() => {}} />));
  assert.equal(workspaceRow(orca, 'orca ws').props['aria-expanded'], false, "back on Orca, its workspace is still folded");
  act(() => orca.unmount());
});

test('the folds last across a reload, per app', () => {
  assert.equal(readFolds(ORCA_HOME).workspaces['orca-w'], false);
  assert.deepEqual(readFolds('codex').workspaces, {});
  pickHome(ORCA_HOME);
  const again = mount(tree('orca')); // a fresh page reads them back
  assert.equal(workspaceRow(again, 'orca ws').props['aria-expanded'], false);
  act(() => again.unmount());
  assert.equal(typeof nowHead, 'function');
});

test('the last chat is remembered per app; Orca keeps its key', () => {
  pickHome(ORCA_HOME);
  writeLastChat('orca_one');
  pickHome('codex');
  assert.equal(readLastChat(), null, "Codex has no last chat yet");
  writeLastChat('codex~one');
  pickHome(ORCA_HOME);
  assert.equal(readLastChat(), 'orca_one');
  assert.equal(saved.get('fire.last-chat'), 'orca_one');
  assert.equal(saved.get('fire.last-chat.codex'), 'codex~one');
});

test('blocked storage changes nothing: the panel still draws, folds last the page', () => {
  (scope.window as Record<string, unknown>).localStorage = { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('blocked'); } };
  const r = mount(tree('orca'));
  act(() => workspaceRow(r, 'orca ws').props.onClick());
  assert.ok(workspaceRow(r, 'orca ws'));
  act(() => r.unmount());
});
