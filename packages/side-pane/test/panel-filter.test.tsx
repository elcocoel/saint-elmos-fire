// The side panel's "Filter chats" field, as Orca's own sidebar search does it (the worktree palette its
// sidebar Search opens, WorktreeJumpPalette @ ccd4592). Escape ends the search: the query goes and focus returns to
// where it was (Orca's palette closes, its next open starts empty, focus goes back to the previous surface); an
// Escape that ends an IME composition is the IME's. A query that matches nothing shows Orca's empty state and words.
import assert from 'node:assert/strict';
import test from 'node:test';

import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

import { OrcaPanel } from '../src/OrcaPanel.tsx';
import { ORCA_HOME, pickHome } from '@elmo/orca-client/homes.ts';
import type { OrcaTree, TreeChat } from '@elmo/orca-client/orca-tree.ts';

const NOW = 1794785437832;
const H = 3_600_000;
const chat = (sessionId: string, state: TreeChat['state'], ago: number): TreeChat => ({
  sessionId, title: `Title ${sessionId}`, agent: sessionId.split('_')[0], state, background: false, outcome: 'success',
  lastActiveAt: NOW - ago, selectable: true,
});
const ws = (id: string, name: string, chats: TreeChat[]) => ({ id, name, status: 'in-progress', lastActivityAt: null, unread: false, pinned: false, unregistered: false, chats });
const TREE: OrcaTree = {
  capturedAt: NOW,
  selected: null,
  projects: [
    { id: 'p1', name: 'Fire', lastActiveAt: NOW, workspaces: [ws('w1', 'Fire', [chat('claude_live', 'working', 1000), chat('codex_test', 'done', 2 * H)])] },
  ],
};

// Text only in asserts (never a React node).
function textOf(node: TestRenderer.ReactTestInstance | string): string {
  return typeof node === 'string' ? node : node.children.map(textOf).join('');
}

function render(home = ORCA_HOME, more: Partial<React.ComponentProps<typeof OrcaPanel>> = {}) {
  pickHome(home);
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => {
    renderer = TestRenderer.create(<OrcaPanel tree={TREE} error={null} selectedId={null} onSelect={() => {}} {...more} />);
  });
  const input = () => renderer.root.find((n) => n.type === 'input' && n.props['aria-label'] === 'Filter chats');
  const type = (value: string) => act(() => { input().props.onChange({ target: { value } }); });
  const rowIds = () => renderer.root.findAll((n) => n.type === 'button' && n.props['data-session-id'] !== undefined).map((n) => String(n.props['data-session-id']));
  const heads = () => renderer.root.findAll((n) => n.props.className === 'fm-section').length;
  return { renderer, input, type, rowIds, heads };
}

function escape(input: TestRenderer.ReactTestInstance, { composing = false } = {}) {
  const calls = { prevented: 0, blurred: 0 };
  act(() => {
    input.props.onKeyDown({
      key: 'Escape',
      nativeEvent: { isComposing: composing, keyCode: composing ? 229 : 27 },
      preventDefault: () => { calls.prevented += 1; },
      stopPropagation: () => {},
      currentTarget: { blur: () => { calls.blurred += 1; } },
    });
  });
  return calls;
}

test('Escape clears the filter and the list comes back whole', () => {
  const { input, type, rowIds } = render();
  type('codex');
  assert.deepEqual(rowIds(), ['codex_test']);
  const calls = escape(input());
  assert.equal(input().props.value, '');
  assert.deepEqual(rowIds().sort(), ['claude_live', 'claude_live', 'codex_test'], 'Now and the workspace again');
  assert.equal(calls.prevented, 1, 'handled here, not left to the browser (Chrome empties a search field; others need not)');
});

test("the field takes its words in Orca's own list too, with Orca's pages around the projects", () => {
  const { input, type, rowIds } = render(ORCA_HOME, { projectNavigation: { header: <i />, footer: <i /> } });
  type('codex');
  assert.equal(input().props.value, 'codex');
  assert.deepEqual(rowIds(), ['codex_test']);
  escape(input());
  assert.equal(input().props.value, '');
  assert.deepEqual(rowIds().sort(), ['claude_live', 'codex_test']);
});

test('Escape gives focus back to where it was before the field, else leaves the field', () => {
  const { input, type } = render();
  let focused = 0;
  const before = { isConnected: true, focus: () => { focused += 1; } };
  act(() => { input().props.onFocus({ relatedTarget: before }); });
  type('zzz');
  const calls = escape(input());
  assert.equal(focused, 1, 'back to the element that had focus');
  assert.equal(calls.blurred, 0);
  // Came from nowhere (a click from the page body): the field just lets go.
  act(() => { input().props.onFocus({ relatedTarget: null }); });
  type('zzz');
  assert.equal(escape(input()).blurred, 1);
});

test('an Escape that ends an IME composition belongs to the IME', () => {
  const { input, type } = render();
  type('cod');
  const calls = escape(input(), { composing: true });
  assert.equal(input().props.value, 'cod');
  assert.equal(calls.prevented + calls.blurred, 0);
});

test("a filter that matches nothing shows Orca's empty state once the app has looked too, not an empty Now", async () => {
  const before = globalThis.fetch;
  globalThis.fetch = async () => Response.json({ more: false });
  const { renderer, type, heads } = render('codex');
  type('nothing like this');
  assert.match(textOf(renderer.root), /Searching…/);
  assert.equal(renderer.root.findAll((n) => n.props.className === 'fm-empty').length, 0);
  await act(async () => { await new Promise((done) => setTimeout(done, 350)); });
  globalThis.fetch = before;
  const status = renderer.root.findAll((n) => n.props.className === 'fm-empty');
  assert.equal(status.length, 1);
  assert.equal(status[0]!.props.role, 'status');
  assert.deepEqual(
    status[0]!.findAll((n) => n.type === 'p').map(textOf),
    ['No results match your search', 'Try a chat title, workspace, project, or agent.'],
  );
  assert.equal(heads(), 0, 'no Now and no project bands');
  assert.equal(textOf(renderer.root).includes('Nothing working right now'), false);
  // Some match but none is live: Now keeps its own line.
  type('codex');
  assert.equal(renderer.root.findAll((n) => n.props.className === 'fm-empty').length, 0);
  assert.equal(textOf(renderer.root).includes('Nothing working right now'), true);
});

test("Orca's own list has every chat: words that match nothing say so at once", () => {
  const { renderer, type } = render();
  type('nothing like this');
  assert.equal(textOf(renderer.root).includes('Searching…'), false);
  assert.equal(renderer.root.findAll((n) => n.props.className === 'fm-empty').length, 1);
  act(() => renderer.unmount());
});

test('a chat its app found by the words is shown, whatever its title says; new words start again', async () => {
  const before = globalThis.fetch;
  globalThis.fetch = (async (url: string) => ({ ok: true, json: async () => ({ more: true, found: url.endsWith('find=witness') ? ['codex_test'] : [] }) })) as unknown as typeof fetch;
  const pause = () => act(async () => { await new Promise((done) => setTimeout(done, 350)); });
  const { renderer, type, rowIds } = render('codex');
  try {
    type('witness');
    assert.deepEqual(rowIds(), []);
    await pause();
    assert.deepEqual(rowIds(), ['codex_test']);
    type('witnesses');
    await pause();
    assert.deepEqual(rowIds(), []);
  } finally { act(() => renderer.unmount()); globalThis.fetch = before; }
});

test("the rail's Search gives the filter the keys, each time it is pressed and only then", () => {
  let focused = 0;
  pickHome(ORCA_HOME);
  const panel = (asked: number) => <OrcaPanel tree={TREE} error={null} selectedId={null} onSelect={() => {}} filterAsked={asked} />;
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => {
    renderer = TestRenderer.create(panel(0), { createNodeMock: (element) => element.type === 'input' ? { focus: () => { focused += 1; } } : null });
  });
  assert.equal(focused, 0);
  for (const asked of [1, 1, 0, 2]) act(() => renderer.update(panel(asked)));
  assert.equal(focused, 2);
  act(() => renderer.unmount());
});
