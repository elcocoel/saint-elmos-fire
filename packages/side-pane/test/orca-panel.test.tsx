// Companion tests: the Orca panel's rows and click-to-select (packages/side-pane/src/OrcaPanel.tsx).
import assert from 'node:assert/strict';
import test from 'node:test';

import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

import { OrcaPanel } from '../src/OrcaPanel.tsx';
import type { OrcaTree, TreeChat } from '@elmo/orca-client/orca-tree.ts';

const NOW = 1794785437832;
const H = 3_600_000;
const chat = (sessionId: string, state: TreeChat['state'], ago: number, extra: Partial<TreeChat> = {}): TreeChat => ({
  sessionId, title: `Title ${sessionId}`, agent: sessionId.split('_')[0], state, background: false, outcome: 'success',
  lastActiveAt: NOW - ago, selectable: true, ...extra,
});
const ws = (id: string, name: string, chats: TreeChat[]) => ({ id, name, status: 'in-progress', lastActivityAt: null, unread: false, pinned: false, unregistered: false, chats });
const TREE: OrcaTree = {
  capturedAt: NOW,
  selected: null,
  projects: [
    { id: 'p1', name: 'Fire', lastActiveAt: NOW, workspaces: [ws('w1', 'Fire', [
      chat('claude_live', 'working', 1000),
      chat('opencode_test', 'done', 2 * H),
      chat('claude_locked', 'done', 3 * H, { selectable: false }),
      chat('codex_old', 'done', 30 * H),
    ])] },
    { id: 'p2', name: 'Quiet', lastActiveAt: NOW - 50 * H, workspaces: [ws('w2', 'main', [chat('claude_quiet', 'done', 50 * H)])] },
  ],
};

function render(selectedId: string | null = null) {
  const picked: string[] = [];
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => {
    renderer = TestRenderer.create(<OrcaPanel tree={TREE} error={null} selectedId={selectedId} onSelect={(id) => picked.push(id)} />);
  });
  const rows = (id: string) => renderer.root.findAll((n) => n.type === 'button' && n.props['data-session-id'] === id);
  const click = (node: TestRenderer.ReactTestInstance) => act(() => { node.props.onClick({ currentTarget: { blur() {} } }); });
  return { renderer, picked, rows, click };
}

test('rows: Now and the project both list a live chat; glyph, dot, age', () => {
  const { rows } = render();
  const live = rows('claude_live');
  assert.equal(live.length, 2, 'once in Now, once under its workspace');
  const text = live[0].findAll((n) => typeof n.props.className === 'string').map((n) => n.props.className);
  assert.ok(text.includes('fm-glyph') && text.includes('fm-dot') && text.includes('fm-trail'));
  // Orca's provider logo for the chat's agent (strings only in asserts: see orca-notices.test.tsx).
  // The logo's slot also holds its context stroke (none here: nothing on screen reads a context in a test).
  assert.equal(String(live[0].findByProps({ className: 'fm-glyph' }).props.children?.[0]?.props?.agent), 'claude');
  assert.equal(live[0].findByProps({ className: 'fm-trail' }).children.join(''), 'now');
});

test('click selects a selectable chat; a disabled or current row does nothing', () => {
  const { picked, rows, click } = render('opencode_test');
  click(rows('claude_live')[0]);
  click(rows('claude_locked')[0]);
  click(rows('opencode_test')[0]);
  assert.deepEqual(picked, ['claude_live']);
  assert.equal(rows('claude_locked')[0].props['aria-disabled'], 'true');
  assert.equal(rows('opencode_test')[0].props['aria-current'], 'true');
});

/** An open fold draws its rows; a folded one (once its height has run in: at once here, with no animations) has
 *  none in the page (performance). A row that is drawn sits in no folded fold. */
function folded(node: TestRenderer.ReactTestInstance): boolean {
  for (let at: TestRenderer.ReactTestInstance | null = node; at; at = at.parent) {
    if (at.props?.className === 'fm-fold' && at.props['data-folded'] === '') return true;
  }
  return false;
}

test('done chats older than a day fold into "earlier"; quiet workspaces start folded', () => {
  const { renderer, rows, click } = render();
  assert.equal(rows('codex_old').length, 0, 'folded into "earlier": not drawn');
  assert.equal(rows('claude_quiet').length, 0, 'workspace untouched for 50 h starts folded: its rows are not drawn');
  assert.equal(folded(rows('opencode_test')[0]), false);
  // Fire's workspace comes first; the quiet one has its own (folded) "earlier" row.
  const earlier = renderer.root.findAll((n) => n.type === 'button' && n.props.className === 'fm-row fm-row--muted')[0];
  click(earlier);
  assert.equal(rows('codex_old').length > 0, true);
  assert.equal(folded(rows('codex_old')[0]), false);
});

test('a project band folds and opens its workspaces; a workspace row carries the branch mark', () => {
  const { renderer, rows, click } = render();
  const band = renderer.root.findAll((n) => n.type === 'button' && n.props.className?.split(' ').includes('fm-shead-button'))
    .find((n) => n.findAll((c) => c.props?.className === 'fm-shead-title' && c.children.includes('Fire')).length > 0)!;
  click(band);
  assert.equal(rows('opencode_test').length, 0, 'the folded band draws none of its rows');
  click(band);
  assert.equal(rows('opencode_test').length > 0, true);
  assert.equal(folded(rows('opencode_test')[0]), false);
  const workspace = renderer.root.findAll((n) => n.type === 'button' && n.props.className === 'fm-row fm-row--workspace')[0];
  assert.equal(workspace.findAll((n) => n.type === 'svg' && n.props.className === 'fm-ws-icon').length, 1);
});

test('a nested workspace sits under its parent, one step in, with its chats under it', () => {
  const child = { ...ws('nb', 'neobank-brain', [chat('claude_nb', 'done', 2 * H)]), children: [] };
  const parent = { ...ws('wd', '002-strategist', [chat('claude_meta', 'done', 1 * H)]), children: [child] };
  const tree: OrcaTree = { capturedAt: NOW, selected: null, projects: [{ id: 'p', name: 'Workflow Design', lastActiveAt: NOW, workspaces: [parent] }] };
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => { renderer = TestRenderer.create(<OrcaPanel tree={tree} error={null} selectedId={null} onSelect={() => {}} />); });
  const workspaces = renderer.root.findAll((n) => n.type === 'button' && n.props.className === 'fm-row fm-row--workspace');
  assert.deepEqual(workspaces.map((w) => [w.findByProps({ className: 'fm-label' }).children.join(''), w.props['data-depth']]),
    [['002-strategist', 0], ['neobank-brain', 1]]);
  assert.equal(workspaces[0].findByProps({ className: 'fm-trail' }).children.join(''), '2', 'the parent counts nested chats');
  const nbChat = renderer.root.find((n) => n.type === 'button' && n.props['data-session-id'] === 'claude_nb');
  assert.equal(nbChat.props['data-depth'], 2);
  assert.equal(nbChat.props.style['--fm-depth'], 2);
  assert.equal(folded(nbChat), false);
  act(() => { workspaces[0].props.onClick(); });
  assert.equal(renderer.root.findAll((n) => n.type === 'button' && n.props['data-session-id'] === 'claude_nb').length, 0,
    'folding the parent folds the nested workspace with it');
  assert.equal(renderer.root.findAll((n) => n.type === 'button' && n.props.className === 'fm-row fm-row--workspace').length, 1);
});

test('audio replay: an unheard chat carries Fire\'s queued-audio mark (ship round: a small speaker, not the working light\'s colour), with Fire\'s words; the current chat never', () => {
  const tree: OrcaTree = { ...TREE, projects: [{ id: 'p1', name: 'Fire', lastActiveAt: NOW, workspaces: [ws('w1', 'Fire', [
    chat('opencode_heard', 'done', 1000),
    chat('claude_unheard', 'done', 2000, { unheard: true }),
    chat('codex_current', 'done', 3000, { unheard: true }),
  ])] }] };
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => {
    renderer = TestRenderer.create(<OrcaPanel tree={tree} error={null} selectedId="codex_current" onSelect={() => {}} />);
  });
  const dots = (id: string) => renderer.root
    .findAll((n) => n.type === 'button' && n.props['data-session-id'] === id)
    .flatMap((row) => row.findAll((n) => n.props.title === 'Audio queued — select to play'));
  assert.ok(dots('claude_unheard').length >= 1);
  assert.equal(String(dots('claude_unheard')[0].props.className), 'fm-unheard');
  assert.equal(dots('opencode_heard').length, 0);
  assert.equal(dots('codex_current').length, 0);
});

test('Fire keeps inline chats visible when Orca has compact workspace cards', (context) => {
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', { configurable: true, value: new EventTarget() });
  context.after(() => {
    if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow);
    else Reflect.deleteProperty(globalThis, 'window');
  });
  const preferences = { worktreeCardProperties: ['status', 'unread'] };
  const tree: OrcaTree = { ...TREE, live: true, sidebar: { activeWorkspace: null, preferences, statuses: [] } };
  const workspacePanel = { refresh: async () => {}, visible: true, setVisible: () => {}, duplicatePins: false,
    preferences, updatePrefs: () => {} };
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => {
    renderer = TestRenderer.create(<OrcaPanel tree={tree} error={null} selectedId={null} onSelect={() => {}} workspacePanel={workspacePanel} />);
  });
  const done = () => renderer.root.findAll((node) => node.type === 'button' && node.props['data-session-id'] === 'opencode_test');
  assert.equal(done().length, 1);
  const filter = renderer.root.findByProps({ 'aria-label': 'Filter chats' });
  act(() => { filter.props.onChange({ target: { value: 'opencode_test' } }); });
  assert.equal(done().length, 1);
});
