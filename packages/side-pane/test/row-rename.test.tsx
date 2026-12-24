// Rename by hand in the side panel (the panel and chat menu every door shares). A row's right-click menu (the same
// menu as a pane tab's) has Orca's "Change title"; it opens the row's title as a field in place, Enter keeps the name,
// the row draws it at once. A hidden chat's row has no field, so its menu has no rename.
import assert from 'node:assert/strict';
import test from 'node:test';

import { register } from 'node:module';
import { pathToFileURL } from 'node:url';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

import type { OrcaTree, TreeChat } from '@elmo/orca-client/orca-tree.ts';

const reactDom = pathToFileURL(`${process.cwd()}/node_modules/react-dom/index.js`).href;
register(
  'data:text/javascript,' +
    encodeURIComponent(
      [
        "export async function load(url, context, next) { return url.endsWith('.css') ? { format: 'module', source: 'export default {};', shortCircuit: true } : next(url, context); }",
        `export async function resolve(specifier, context, next) { return specifier === 'react-dom' ? { url: 'data:text/javascript,' + encodeURIComponent("import RD from '${reactDom}'; export const createPortal = (children) => children; export const flushSync = RD.flushSync; export default { ...RD, createPortal };"), shortCircuit: true } : next(specifier, context); }`,
      ].join('\n'),
    ),
);

const scope = globalThis as Record<string, unknown>;
scope.window ??= { innerWidth: 1440, innerHeight: 900, addEventListener() {}, removeEventListener() {} };
scope.document ??= { activeElement: null, addEventListener() {}, removeEventListener() {}, querySelector: () => null };
scope.CSS ??= { escape: (value: string) => value };

const { OrcaPanel } = await import('../src/OrcaPanel.tsx');
const { ChatLifecycleProvider } = await import('@elmo/chat-lifecycle/ChatLifecycle.tsx');
const { setOffers } = await import('@elmo/orca-client/offers.ts');

const NOW = Date.now();
const chat = (sessionId: string, title: string): TreeChat => ({
  sessionId, title, agent: 'claude', state: 'done', background: false, outcome: 'success', lastActiveAt: NOW - 60_000, selectable: true,
});
const TREE: OrcaTree = {
  capturedAt: NOW,
  selected: null,
  projects: [{
    id: 'p1', name: 'fire', lastActiveAt: NOW, workspaces: [
      { id: 'repo::/w1', name: 'fire', status: null, lastActivityAt: null, unread: false, pinned: false, unregistered: false,
        chats: [chat('claude_row', 'Row name')], hidden: [chat('claude_hid', 'Hidden one')] },
    ],
  }],
};
let focused = 0; // the field takes the focus and selects its whole title, once
const NODES = {
  createNodeMock: () => ({
    getBoundingClientRect: () => ({ top: 4, bottom: 28, left: 0, right: 200, width: 200, height: 24 }),
    querySelector: () => null, querySelectorAll: () => [], focus() { focused += 1; }, select() {}, blur() {}, contains: () => false,
    value: '', setSelectionRange() {}, scrollLeft: 0,
    addEventListener() {}, removeEventListener() {}, scrollIntoView() {},
  }),
};
const textOf = (node: TestRenderer.ReactTestInstance): string =>
  node.children.map((c) => (typeof c === 'string' ? c : textOf(c))).join('');
const rightClick = (node: TestRenderer.ReactTestInstance) =>
  act(() => { node.props.onContextMenu({ preventDefault() {}, stopPropagation() {}, clientX: 10, clientY: 10, currentTarget: node }); });
const menuLabels = (r: TestRenderer.ReactTestRenderer) =>
  r.root.findAll((n) => n.props.className === 'fm-chat-menu-label').map(textOf);

test('a panel row: its menu\'s "Change title" opens the field in the row; Enter keeps the name, drawn at once', async () => {
  setOffers([]);
  const calls: string[] = [];
  const real = globalThis.fetch;
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    calls.push(`${init?.method} ${url} ${init?.body}`);
    return new Response(JSON.stringify({ ok: true }));
  }) as typeof fetch;
  try {
    let r!: TestRenderer.ReactTestRenderer;
    act(() => {
      r = TestRenderer.create(
        <ChatLifecycleProvider chatState={() => 'done'} onClosed={() => {}} onOpened={() => {}} refreshTree={async () => {}}>
          <OrcaPanel tree={TREE} error={null} selectedId={null} onSelect={() => {}} />
        </ChatLifecycleProvider>,
        NODES,
      );
    });
    const row = r.root.find((n) => n.type === 'button' && n.props['data-session-id'] === 'claude_row');
    rightClick(row);
    assert.deepEqual(menuLabels(r), ['Hide', 'Stop and close', 'Change title']);
    const change = r.root.find((n) => n.props.role === 'menuitem' && n.props['data-menu-key'] === 'rename');
    act(() => change.props.onClick({ stopPropagation() {}, currentTarget: { blur() {} } }));
    const field = r.root.find((n) => n.type === 'input' && n.props['data-row-rename-input'] === 'true');
    assert.equal(field.props.value, 'Row name');
    assert.equal(field.props['aria-label'], 'Rename chat Row name');
    // In place, as a tab's: the field stands where the title stood; the row keeps its logo, light and age.
    const editing = r.root.find((n) => n.props['data-rename-session-id'] === 'claude_row');
    assert.equal(editing.props.className, 'fm-row');
    assert.equal(textOf(editing.find((n) => n.props.className === 'fm-trail')), '1m');
    assert.equal(editing.findAll((n) => n.props.className === 'fm-glyph').length, 1);
    const opened = focused;
    act(() => field.props.onChange({ target: { value: 'B' } }));
    act(() => field.props.onChange({ target: { value: 'Better name' } }));
    assert.equal(focused, opened, 'a letter does not select the title again: the next one would replace it');
    act(() => {
      r.root.find((n) => n.type === 'input' && n.props['data-row-rename-input'] === 'true').props.onKeyDown({
        key: 'Enter', preventDefault() {}, stopPropagation() {}, nativeEvent: { isComposing: false } });
    });
    const after = r.root.find((n) => n.type === 'button' && n.props['data-session-id'] === 'claude_row');
    assert.ok(textOf(after).includes('Better name'), 'drawn at once');
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    assert.deepEqual(calls, ['POST /api/chats/claude_row/rename {"title":"Better name"}']);

    const hiddenHead = r.root.find((n) => n.type === 'button' && /fm-row--hidden-head/.test(n.props.className ?? ''));
    act(() => hiddenHead.props.onClick({ currentTarget: { blur() {} } }));
    const hidden = r.root.find((n) => n.type === 'button' && n.props['data-hidden-session-id'] === 'claude_hid');
    rightClick(hidden);
    assert.deepEqual(menuLabels(r), ['Show', 'Stop and close'], 'no field to open: no rename');
    act(() => r.unmount());
  } finally {
    globalThis.fetch = real;
  }
});
