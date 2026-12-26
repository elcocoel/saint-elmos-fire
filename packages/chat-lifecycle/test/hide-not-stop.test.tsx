// A chat can disappear from view without being stopped: closing hides a chat, it never
// stops it. The x on a pane tab and the side panel's close hide the chat: it leaves the
// panes and the ordinary list, keeps running, and sits in a "hidden" fold in its workspace (its live dot still shown);
// a click there brings it back into a pane. "Stop and close" (Orca's close, asked first when the chat works) is a
// separate choice in the tab's and the row's menus (right-click, as Orca's tab context menu).
// The test renderer has no DOM: portals render in place (a loader hook below), and the few DOM globals the menu
// touches are stand-ins.
import assert from 'node:assert/strict';
import test from 'node:test';

import { register } from 'node:module';
import { pathToFileURL } from 'node:url';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

import type { OrcaTree, TreeChat } from '@elmo/orca-client/orca-tree.ts';
import type { ChatLifecycle } from '../src/lifecycle-context.ts';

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

const { OrcaPanel } = await import('@elmo/side-pane/OrcaPanel.tsx');
const { ClosedFold } = await import('../src/PanelPieces.tsx');
const { LifecycleContext } = await import('../src/lifecycle-context.ts');
const { ChatLifecycleProvider, useChatLifecycle } = await import('../src/ChatLifecycle.tsx');
const TabGroupPanel = (await import('@elmo/transcript/orca/components/tab-group/TabGroupPanel.tsx')).default;
const { hideChat, showChat } = await import('@elmo/orca-client/hidden-chats-api.ts');

const NOW = 1794785437832;
const H = 3_600_000;
const chat = (sessionId: string, extra: Partial<TreeChat> = {}): TreeChat => ({
  sessionId, title: `Title ${sessionId}`, agent: sessionId.split('_')[0], state: 'done', background: false,
  outcome: 'success', lastActiveAt: NOW - H, selectable: true, ...extra,
});
const TREE: OrcaTree = {
  capturedAt: NOW,
  selected: null,
  projects: [{
    id: 'p1', name: 'Fire', lastActiveAt: NOW, workspaces: [
      { id: 'repo::/w1', name: 'Fire', status: null, lastActivityAt: null, unread: false, pinned: false, unregistered: false,
        chats: [chat('opencode_open')],
        hidden: [chat('codex_busy', { state: 'working', lastActiveAt: NOW - 60_000, title: 'Busy essay' }), chat('claude_quiet')] },
      { id: 'repo::/w2', name: 'only-hidden', status: null, lastActivityAt: null, unread: false, pinned: false, unregistered: false,
        chats: [], hidden: [chat('codex_alone', { state: 'blocked', lastActiveAt: NOW - 120_000 })] },
    ],
  }],
};

const NODES = {
  createNodeMock: () => ({
    getBoundingClientRect: () => ({ top: 4, bottom: 28, left: 600, right: 624, width: 24, height: 24 }),
    querySelector: () => null,
    querySelectorAll: () => [],
    focus() {},
    blur() {},
    contains: () => false,
    addEventListener() {},
    removeEventListener() {},
    scrollLeft: 0,
    clientWidth: 0,
    clientLeft: 0,
  }),
};
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
const textOf = (node: TestRenderer.ReactTestInstance): string =>
  node.children.map((c) => (typeof c === 'string' ? c : textOf(c))).join('');

function recorder() {
  const calls: string[] = [];
  const lifecycle: ChatLifecycle = {
    requestClose: (id) => calls.push(`close:${id}`),
    reopen: (id) => calls.push(`reopen:${id}`),
    startIn: (target) => calls.push(`start:${target.worktreeId}`),
    openInOrca: (action) => calls.push(`orca:${action}`),
    pending: new Set(),
    hide: (id) => calls.push(`hide:${id}`),
    show: (id) => calls.push(`show:${id}`),
    openChatMenu: (id, at, options) => calls.push(`menu:${id}:${options?.hidden ? 'hidden' : 'open'}:${at.x},${at.y}:${options?.state ?? ''}`),
  };
  return { calls, lifecycle };
}

function renderPanel(lifecycle: ChatLifecycle) {
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => {
    renderer = TestRenderer.create(
      <LifecycleContext.Provider value={lifecycle}>
        <OrcaPanel tree={TREE} error={null} selectedId={null} onSelect={() => {}} />
      </LifecycleContext.Provider>,
    );
  });
  return { renderer, all: (pred: (n: TestRenderer.ReactTestInstance) => boolean) => renderer.root.findAll(pred) };
}

const click = (node: TestRenderer.ReactTestInstance) =>
  act(() => { node.props.onClick({ stopPropagation() {}, preventDefault() {}, button: 0, currentTarget: { blur() {}, parentElement: null } }); });
const rightClick = (node: TestRenderer.ReactTestInstance, x = 40, y = 50) =>
  act(() => { node.props.onContextMenu({ preventDefault() {}, stopPropagation() {}, clientX: x, clientY: y, currentTarget: node }); });

test('the side panel: a row x hides the chat (never Orca\'s close), and right-click opens its menu', () => {
  const { calls, lifecycle } = recorder();
  const { all } = renderPanel(lifecycle);
  const hideButtons = all((n) => n.type === 'button' && n.props['data-hide-session-id']);
  assert.deepEqual(hideButtons.map((b) => b.props['data-hide-session-id']), ['opencode_open']);
  assert.equal(hideButtons[0].props['aria-label'], 'Hide Title opencode_open');
  click(hideButtons[0]);
  const row = all((n) => n.type === 'button' && n.props['data-session-id'] === 'opencode_open')[0];
  rightClick(row, 40, 50);
  assert.deepEqual(calls, ['hide:opencode_open', 'menu:opencode_open:open:40,50:done']);
});

test('the side panel: each workspace has a "hidden" fold with live dots; a click shows the chat again', () => {
  const { calls, lifecycle } = recorder();
  const { all } = renderPanel(lifecycle);
  // Hidden chats are out of the ordinary list and out of Now while they work (codex_busy); one that needs you
  // (codex_alone, blocked on a permission) comes back into Now until it is answered, never into its
  // workspace's ordinary list.
  const ordinary = all((n) => n.type === 'button' && typeof n.props['data-session-id'] === 'string'
    && !n.props.className?.includes('fm-row--now-hidden')).map((n) => n.props['data-session-id']);
  assert.deepEqual([...new Set(ordinary)], ['opencode_open']);
  const nowSection = all((n) => n.props.id === 'fm-section-now')[0];
  const nowRows = nowSection.findAll((n) => n.type === 'button' && typeof n.props['data-session-id'] === 'string');
  assert.deepEqual(nowRows.map((r) => r.props['data-session-id']), ['codex_alone']);
  assert.match(textOf(nowSection.findByProps({ className: 'fm-shead-count' })), /^1 needs you · 1$/);
  click(nowRows[0]);                                                                     // answering starts by showing it
  assert.deepEqual(calls.splice(0), ['show:codex_alone']);
  const heads = all((n) => n.type === 'button' && /fm-row--hidden-head/.test(n.props.className ?? ''));
  assert.deepEqual(heads.map((h) => textOf(h.findByProps({ className: 'fm-label' }))), ['2 hidden', '1 hidden']);
  assert.equal(all((n) => n.type === 'button' && n.props['data-hidden-session-id']).length, 0, 'folded: not drawn');
  for (const head of heads) click(head);
  const rows = all((n) => n.type === 'button' && n.props['data-hidden-session-id']);
  assert.deepEqual(rows.map((r) => r.props['data-hidden-session-id']), ['codex_busy', 'claude_quiet', 'codex_alone']);
  const dots = (r: TestRenderer.ReactTestInstance) => r.findAll((n) => n.props.className === 'fm-dot').map((d) => d.props['data-s']);
  assert.deepEqual(rows.map(dots), [['working'], [], ['blocked']]);               // the working dot still shows
  // A workspace whose chats are all hidden is still listed, and stays open by its hidden chats' activity (hiding a
  // chat does not fold its workspace away; its "N hidden" head stays in view).
  const workspaceRows = all((n) => n.type === 'button' && /fm-row--workspace/.test(n.props.className ?? ''));
  assert.deepEqual(workspaceRows.map((w) => textOf(w.findByProps({ className: 'fm-label' }))), ['Fire', 'only-hidden']);
  assert.deepEqual(workspaceRows.map((w) => w.props['aria-expanded']), [true, true]);
  click(rows[0]);
  rightClick(rows[2], 7, 9);
  assert.deepEqual(calls, ['show:codex_busy', 'menu:codex_alone:hidden:7,9:blocked']);
});

test('the "closed" fold names Orca for Orca\'s own chats only', () => {
  const tip = (sessionId: string) => {
    let renderer!: TestRenderer.ReactTestRenderer;
    act(() => {
      renderer = TestRenderer.create(
        <LifecycleContext.Provider value={recorder().lifecycle}>
          <ClosedFold closed={[{ sessionId, title: 'Shut', agent: 'codex', model: null, lastActiveAt: NOW, messageCount: null, selectable: true }]}
            depth={1} now={NOW} depthStyle={() => ({})} renderFold={() => null} caret={null} />
        </LifecycleContext.Provider>,
      );
    });
    return renderer.root.findByType('button').props.title;
  };
  assert.equal(tip('codex_shut'), 'Chats closed in Orca; their history is kept. Click one to reopen it.');
  assert.equal(tip('someapp~shut'), 'Chats closed; their history is kept. Click one to reopen it.');
});

test('a pane tab: its x says Hide and calls the host; right-click goes to the host too', () => {
  const closed: string[] = [];
  const menus: string[] = [];
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => {
    renderer = TestRenderer.create(
      <TabGroupPanel
        groupId="g1"
        tabs={[{ id: 'codex_busy', title: 'Busy essay', agent: 'codex', glyph: null }]}
        activeTabId="codex_busy"
        isFocused
        hasSplitGroups={false}
        edges={{ touchesLeftEdge: true, touchesRightEdge: true, touchesTopEdge: true, touchesBottomEdge: true,
          suppressLeftBorder: false, suppressRightBorder: false, suppressBottomBorder: false }}
        onActivateTab={() => {}}
        onCloseTab={(id) => closed.push(id)}
        onTabContextMenu={(id, event) => menus.push(`${id}:${event.clientX}`)}
        closeAction={{ verb: 'Hide', hint: 'Hide: it keeps running' }}
      >
        <div />
      </TabGroupPanel>,
      NODES,
    );
  });
  const x = renderer.root.find((n) => n.type === 'button' && n.props['data-tab-close-button'] === 'true');
  assert.equal(x.props['aria-label'], 'Hide tab Busy essay');
  assert.equal(x.parent?.props.label, 'Hide: it keeps running'); // the tab's x names itself through the shared Tooltip
  click(x);
  const tab = renderer.root.find((n) => n.props.role === 'tab');
  rightClick(tab, 321);
  assert.deepEqual(closed, ['codex_busy']);
  assert.deepEqual(menus, ['codex_busy:321']);
});

function stubFetch(answer: (url: string, init?: RequestInit) => Response) {
  const calls: string[] = [];
  const real = globalThis.fetch;
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    calls.push(`${init?.method ?? 'GET'} ${url}${init?.body ? ` ${init.body}` : ''}`);
    return answer(url, init);
  }) as typeof fetch;
  return { calls, restore: () => { globalThis.fetch = real; } };
}

function mountProvider(state: string) {
  let lifecycle!: ChatLifecycle;
  function Grab() {
    lifecycle = useChatLifecycle()!;
    return null;
  }
  const events: string[] = [];
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => {
    renderer = TestRenderer.create(
      <ChatLifecycleProvider chatState={() => state} onClosed={(id) => events.push(`closed:${id}`)}
        onOpened={(id) => events.push(`opened:${id}`)} refreshTree={async () => { events.push('refresh'); }}>
        <Grab />
      </ChatLifecycleProvider>,
      NODES,
    );
  });
  return { renderer, events, lifecycle: () => lifecycle };
}

test('the provider: hide never asks and never closes in Orca, even for a working chat; show opens it in a pane', async () => {
  const fetch = stubFetch(() => new Response(JSON.stringify({ ok: true, hidden: [] }), { status: 200 }));
  try {
    const { renderer, events, lifecycle } = mountProvider('working');
    await act(async () => { lifecycle().hide!('codex_busy'); await settle(); });
    assert.deepEqual(fetch.calls, ['POST /api/chats/codex_busy/hide {}']);
    assert.deepEqual(events, ['closed:codex_busy', 'refresh']);
    assert.equal(renderer.root.findAll((n) => n.props?.role === 'alertdialog').length, 0);    // no question
    await act(async () => { lifecycle().show!('codex_busy'); await settle(); });
    assert.deepEqual(fetch.calls.slice(1), ['POST /api/chats/codex_busy/show {}']);
    assert.deepEqual(events.slice(2), ['refresh', 'opened:codex_busy']);
    act(() => renderer.unmount());
  } finally {
    fetch.restore();
  }
});

test('the menu: Hide (or Show for a hidden chat) and a separate "Stop and close", which asks when the chat works', async () => {
  const fetch = stubFetch((url) => new Response(JSON.stringify({ ok: true, stopped: url.endsWith('/close') }), { status: 200 }));
  try {
    const { renderer, events, lifecycle } = mountProvider('done');
    const items = () => renderer.root.findAll((n) => n.type === 'button' && n.props.role === 'menuitem');
    act(() => lifecycle().openChatMenu!('codex_busy', { x: 10, y: 20 }, { state: 'working' }));
    assert.equal(renderer.root.findAll((n) => n.props.role === 'menu').length, 1);
    assert.deepEqual(items().map(textOf), ['Hide', 'Stop and close']);
    act(() => items()[1].props.onClick({ stopPropagation() {}, currentTarget: { blur() {} } }));
    assert.equal(renderer.root.findAll((n) => n.props.role === 'menu').length, 0);              // the menu went
    const ask = renderer.root.find((n) => n.props?.role === 'alertdialog');
    assert.equal(ask.props['aria-label'], 'Stop the running agent and close?');
    // The question is the user's, by click or by voice; the engine is told which chat it asks about
    // (close-ask.ts), and only that. The confirm button is human-only for an agent's controls walk.
    const writes = () => fetch.calls.filter((call) => !call.includes('/api/close-ask'));
    await act(async () => { await settle(); });
    assert.deepEqual(writes(), []);                                                             // nothing stopped yet
    assert.ok(fetch.calls.includes('POST /api/close-ask {"sessionId":"codex_busy"}'), fetch.calls.join('\n'));
    const confirm = ask.find((n) => n.type === 'button' && n.props['data-confirm'] === '');
    assert.equal(confirm.props['data-surface-human-only'], '');
    await act(async () => { confirm.props.onClick(); await settle(); });
    assert.deepEqual(writes(), ['POST /api/chats/codex_busy/close {"stop":true}']);
    assert.ok(fetch.calls.includes('POST /api/close-ask/clear {"sessionId":"codex_busy"}'));   // the question went
    assert.deepEqual(events, ['closed:codex_busy', 'refresh']);

    act(() => lifecycle().openChatMenu!('codex_alone', { x: 1, y: 2 }, { hidden: true, state: 'idle' }));
    assert.deepEqual(items().map(textOf), ['Show', 'Stop and close']);
    await act(async () => { items()[0].props.onClick({ stopPropagation() {}, currentTarget: { blur() {} } }); await settle(); });
    assert.deepEqual(writes().slice(1), ['POST /api/chats/codex_alone/show {}']);
    act(() => renderer.unmount());
  } finally {
    fetch.restore();
  }
});

test('the client: hide and show post to the engine and answer the doors still hiding the chat', async () => {
  const seen: string[] = [];
  const fetcher = async (url: string, init?: RequestInit) => {
    seen.push(`${init?.method} ${url} ${init?.body}`);
    return new Response(JSON.stringify({ ok: true, hidden: url.endsWith('/hide') ? ['fire'] : [] }), { status: 200 });
  };
  assert.deepEqual(await hideChat('codex_a b', fetcher), ['fire']);
  assert.deepEqual(await showChat('codex_a b', fetcher), []);
  assert.deepEqual(seen, ['POST /api/chats/codex_a%20b/hide {}', 'POST /api/chats/codex_a%20b/show {}']);
  const refused = async () => new Response(JSON.stringify({ ok: false, error: 'Orca has no open chat x.' }), { status: 404 });
  await assert.rejects(hideChat('x', refused), /no open chat/);
});

test('the tree: a hidden chat that needs you is placed for Now and the needs-you count', async () => {
  const { hiddenNeedingYou, allHiddenChats } = await import('@elmo/orca-client/orca-tree.ts');
  assert.deepEqual(allHiddenChats(TREE).map((c) => c.sessionId), ['codex_busy', 'claude_quiet', 'codex_alone']);
  const needy = hiddenNeedingYou(TREE);
  assert.deepEqual(needy.map((c) => [c.sessionId, c.workspace.name, c.inHiddenFold]), [['codex_alone', 'only-hidden', true]]);
});

test('the voice after a hide: the chat in view, else none', async () => {
  const { voiceAfterHide } = await import('../src/voice-after-hide.ts');
  const hidden = new Set(['codex_busy']);
  assert.equal(voiceAfterHide({ inView: 'claude_x', voiceOn: 'codex_busy', hidden }), null);   // the floor selects it
  assert.equal(voiceAfterHide({ inView: null, voiceOn: 'codex_busy', hidden }), 'none');
  assert.equal(voiceAfterHide({ inView: null, voiceOn: 'claude_x', hidden }), null);           // not hidden: as before
  assert.equal(voiceAfterHide({ inView: null, voiceOn: null, hidden }), null);
});

test('Agent Agency: a spoken yes closes the asked chat and puts the question away; a spoken no only puts it away', async () => {
  for (const outcome of ['closed', 'kept'] as const) {
    let answered: unknown = null;
    const fetch = stubFetch((url) => new Response(JSON.stringify(
      url === '/api/close-ask' ? { ok: true, pending: null, answered } : { ok: true },
    ), { status: 200 }));
    try {
      const { renderer, events, lifecycle } = mountProvider('working');
      act(() => lifecycle().requestClose('codex_busy', null, 'working'));
      assert.equal(renderer.root.findAll((n) => n.props?.role === 'alertdialog').length, 1);
      answered = { sessionId: 'codex_busy', outcome };                      // the user said yes (or no) to the mic
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 700)); });
      assert.equal(renderer.root.findAll((n) => n.props?.role === 'alertdialog').length, 0, outcome);
      assert.deepEqual(events, outcome === 'closed' ? ['closed:codex_busy', 'refresh'] : []);
      assert.ok(!fetch.calls.some((call) => call.includes('/close {')), 'the page never stops it itself');
      act(() => renderer.unmount());
    } finally {
      fetch.restore();
    }
  }
});
