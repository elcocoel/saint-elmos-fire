// New chats from the tab strip, as in Orca: each pane's strip has Orca's "+" after its tabs (tab-bar-surface.tsx @ ccd4592), a menu of the workspace's
// agents (Orca's default first, then its catalog order; the default's row shows ⌘⌥T); a row starts that agent's chat
// at once in the workspace of the pane's active chat and opens it in that pane; "›" opens the New chat dialog with
// that agent; "Agent settings…" opens Orca's settings; ⌘⌥T starts the default agent's chat for the focused pane.
// The test renderer has no DOM: portals render in place (a loader hook below), and the few DOM globals the menu
// and the strip touch are stand-ins.
import assert from 'node:assert/strict';
import test from 'node:test';

import { register } from 'node:module';
import { pathToFileURL } from 'node:url';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

import type { ChatLifecycle } from '../src/lifecycle-context.ts';
import type { NewChatTarget } from '../src/NewChatDialog.tsx';
import { homedir } from 'node:os';

// Any home folder will do; nothing here depends on whose.
const H = homedir();

const reactDom = pathToFileURL(`${process.cwd()}/node_modules/react-dom/index.js`).href;
register(
  'data:text/javascript,' +
    encodeURIComponent(
      [
        "export async function load(url, context, next) { return url.endsWith('.css') ? { format: 'module', source: 'export default {};', shortCircuit: true } : next(url, context); }",
        // createPortal(children) renders children in place; everything else is react-dom's own.
        `export async function resolve(specifier, context, next) { return specifier === 'react-dom' ? { url: 'data:text/javascript,' + encodeURIComponent("import RD from '${reactDom}'; export const createPortal = (children) => children; export const flushSync = RD.flushSync; export default { ...RD, createPortal };"), shortCircuit: true } : next(specifier, context); }`,
      ].join('\n'),
    ),
);

type Listener = (event: Record<string, unknown>) => void;
const windowListeners = new Map<string, Set<Listener>>();
const scope = globalThis as Record<string, unknown>;
scope.window = {
  innerWidth: 1440,
  innerHeight: 900,
  addEventListener: (type: string, fn: Listener) => { (windowListeners.get(type) ?? windowListeners.set(type, new Set()).get(type)!).add(fn); },
  removeEventListener: (type: string, fn: Listener) => { windowListeners.get(type)?.delete(fn); },
};
scope.document = {
  activeElement: null,
  addEventListener() {},
  removeEventListener() {},
  querySelector: () => null,
};
scope.CSS ??= { escape: (value: string) => value };

const { TabBarNewChat, paneNewChatTarget, useNewChatShortcut, NEW_AGENT_SHORTCUT } = await import(
  '../src/orca/components/tab-bar/TabBarNewChat.tsx'
);
const { ASK_AGAIN_MS } = await import('@elmo/orca-client/ask-again.ts');
const { LifecycleContext } = await import('../src/lifecycle-context.ts');
const { ChatLifecycleProvider, useChatLifecycle } = await import('../src/ChatLifecycle.tsx');
const { orderAgentLaunchPickerAgents, pickTuiAgent } = await import('@elmo/ui/orca/shared/agent-launch/catalog/tui-agent-selection.ts');
const TabGroupPanel = (await import('@elmo/transcript/orca/components/tab-group/TabGroupPanel.tsx')).default;

const rect = { top: 4, bottom: 28, left: 600, right: 624, width: 24, height: 24 };
const NODES = {
  createNodeMock: () => ({
    getBoundingClientRect: () => rect,
    querySelector: () => null,
    querySelectorAll: () => [],
    focus() {},
    contains: () => false,
    addEventListener() {},
    removeEventListener() {},
    scrollLeft: 0,
    clientWidth: 0,
    clientLeft: 0,
  }),
};
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

function stubFetch(answer: (url: string, init?: RequestInit) => Response) {
  const calls: string[] = [];
  const real = globalThis.fetch;
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    calls.push(`${init?.method ?? 'GET'} ${url}${init?.body ? ` ${init.body}` : ''}`);
    return answer(url, init);
  }) as typeof fetch;
  return { calls, restore: () => { globalThis.fetch = real; } };
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

function recorder() {
  const calls: string[] = [];
  const lifecycle: ChatLifecycle = {
    requestClose: () => {},
    reopen: () => {},
    startIn: (target) => calls.push(`dialog:${target.worktreeId}:${target.preferAgent}:${target.groupId}`),
    launch: (target, agent, options) => calls.push(`launch:${target.worktreeId}:${agent}:${target.groupId}${options?.terminal ? ':terminal' : ''}`),
    launching: new Set(),
    openInOrca: (action) => calls.push(`orca:${action}`),
    pending: new Set(),
  };
  return { calls, lifecycle };
}

const target = (worktreeId: string): NewChatTarget => ({ worktreeId, name: 'fire', path: '/x/fire', preferAgent: 'claude', groupId: 'g1' });
const rows = (root: TestRenderer.ReactTestInstance) => root.findAll((n) => n.type === 'button' && typeof n.props['data-agent'] === 'string');
const text = (node: TestRenderer.ReactTestInstance) => node.findAll((n) => typeof n.children?.[0] === 'string').map((n) => n.children.join('')).join(' ');

async function openMenu(lifecycle: ChatLifecycle | null, where: NewChatTarget | null, terminals = false) {
  let renderer!: TestRenderer.ReactTestRenderer;
  const node = <TabBarNewChat target={where} newTerminal={terminals ? { run: () => {} } : null} />;
  act(() => {
    renderer = TestRenderer.create(lifecycle ? <LifecycleContext.Provider value={lifecycle}>{node}</LifecycleContext.Provider> : node, NODES);
  });
  const plus = renderer.root.findAll((n) => n.type === 'button' && n.props['data-tab-new-button'] === '');
  if (plus.length) {
    await act(async () => {
      plus[0].props.onClick({ stopPropagation() {} });
      await settle();
    });
  }
  return { renderer, plus };
}

test('Orca’s order: the default agent first, then the catalog order; the default is the user’s, else the first in order', () => {
  assert.deepEqual(orderAgentLaunchPickerAgents('codex', ['opencode', 'claude', 'codex']), ['codex', 'claude', 'opencode']);
  assert.deepEqual(orderAgentLaunchPickerAgents(null, ['opencode', 'codex', 'claude']), ['claude', 'codex', 'opencode']);
  assert.deepEqual(orderAgentLaunchPickerAgents('grok', ['opencode', 'claude']), ['claude', 'opencode']); // not offered here
  assert.deepEqual(orderAgentLaunchPickerAgents(null, ['zz-new', 'codex', 'aa-new']), ['codex', 'zz-new', 'aa-new']); // unnamed kept, last
  assert.equal(pickTuiAgent('codex', ['claude', 'codex']), 'codex');
  assert.equal(pickTuiAgent('grok', ['opencode', 'claude']), 'claude');
  assert.equal(pickTuiAgent(null, []), null);
});

test('⌘⌥T is Orca’s tab.newAgent on macOS (its key runs tab.new: packages/surface/test/window-keys.test.mts)', () => {
  assert.equal(NEW_AGENT_SHORTCUT, '⌘⌥T');
});

test('a pane’s target is the workspace of its active chat; none for an unknown chat or a workspace Orca dropped', () => {
  const workspace = { id: `repo::${H}/projects/fire`, name: 'fire', unregistered: false };
  assert.deepEqual(paneNewChatTarget('g7', { agent: 'codex', workspace }), {
    worktreeId: workspace.id, name: 'fire', path: `${H}/projects/fire`, preferAgent: 'codex', groupId: 'g7',
  });
  assert.equal(paneNewChatTarget('g7', undefined), null);
  assert.equal(paneNewChatTarget('g7', { agent: 'codex', workspace: { ...workspace, unregistered: true } }), null);
});

test('no "+" without the lifecycle, without its launch, or without a target', async () => {
  const { lifecycle } = recorder();
  const { launch: _, ...noLaunch } = lifecycle;
  for (const [flows, where] of [[null, target('w0')], [noLaunch, target('w0')], [lifecycle, null]] as const) {
    const { renderer, plus } = await openMenu(flows as ChatLifecycle | null, where);
    assert.equal(plus.length, 0);
    act(() => renderer.unmount());
  }
});

test('the menu: Orca’s order with ⌘⌥T on the default; a row starts that agent here; › opens the dialog; Agent settings', async () => {
  const net = stubFetch(() => json({ worktreeId: 'w1', agents: ['opencode', 'claude', 'codex'], defaultAgent: 'codex' }));
  try {
    const { calls, lifecycle } = recorder();
    const { renderer, plus } = await openMenu(lifecycle, target('w1'));
    assert.equal(plus[0].props['aria-label'], 'New tab');
    assert.equal(plus[0].props['aria-expanded'], true);
    assert.deepEqual(net.calls, ['GET /api/workspaces/agents?worktree=w1']);
    const menu = renderer.root.find((n) => n.props.role === 'menu');
    assert.deepEqual(rows(menu).map((r) => r.props['data-agent']), ['codex', 'claude', 'opencode']);
    assert.deepEqual(rows(menu).map(text), [`Codex ${NEW_AGENT_SHORTCUT}`, 'Claude', 'OpenCode']);
    assert.match(text(menu), /Agent settings…/);

    act(() => rows(menu)[1].props.onClick());
    assert.deepEqual(calls, ['launch:w1:claude:g1']);
    assert.equal(renderer.root.findAll((n) => n.props.role === 'menu').length, 0); // the menu closed

    await act(async () => { plus[0].props.onClick({ stopPropagation() {} }); await settle(); });
    const again = renderer.root.find((n) => n.props.role === 'menu');
    act(() => again.find((n) => n.props['data-configure-agent'] === 'opencode').props.onClick());
    assert.equal(calls.at(-1), 'dialog:w1:opencode:g1');

    await act(async () => { plus[0].props.onClick({ stopPropagation() {} }); await settle(); });
    act(() => renderer.root.find((n) => n.props['data-agent-settings'] === '').props.onClick());
    assert.equal(calls.at(-1), 'orca:settings');
    act(() => renderer.unmount());
  } finally {
    net.restore();
  }
});

test('an agent installed while the menu says No agents detected gets its row', async (t) => {
  let agents: string[] = [];
  const net = stubFetch(() => json({ worktreeId: 'w-empty', agents, defaultAgent: null }));
  t.mock.timers.enable({ apis: ['setInterval'] });
  try {
    const { renderer } = await openMenu(recorder().lifecycle, target('w-empty'));
    const menu = () => renderer.root.find((n) => n.props.role === 'menu');
    assert.match(text(menu()), /No agents detected/);
    agents = ['claude'];
    await act(async () => { t.mock.timers.tick(ASK_AGAIN_MS); await settle(); });
    assert.deepEqual(rows(menu()).map((r) => r.props['data-agent']), ['claude']);
    assert.doesNotMatch(text(menu()), /No agents detected/);
    act(() => renderer.unmount());
  } finally { net.restore(); }
});

test('Orca’s "Open agents as": a row starts its agent where Orca says, a terminal where the pane offers one; › passes it on', async () => {
  const net = stubFetch(() => json({ worktreeId: 'w1', agents: ['claude', 'codex'], defaultAgent: 'codex',
    surfaces: { codex: 'terminal', claude: 'chat' } }));
  try {
    const { calls, lifecycle } = recorder();
    let dialog: NewChatTarget | null = null;
    lifecycle.startIn = (where) => { dialog = where; };
    const { renderer, plus } = await openMenu(lifecycle, target('w1'), true);
    const menu = renderer.root.find((n) => n.props.role === 'menu');
    assert.deepEqual(rows(menu).map((r) => [r.props['data-agent'], r.props['data-surface'], r.props.title]),
      [['codex', 'terminal', 'New Codex in a terminal in fire'], ['claude', 'chat', 'New Claude chat in fire']]);
    assert.doesNotMatch(text(menu), /New Terminal Agent/);
    act(() => rows(menu)[0].props.onClick());
    assert.deepEqual(calls, ['launch:w1:codex:g1:terminal']);
    await act(async () => { plus[0].props.onClick({ stopPropagation() {} }); await settle(); });
    act(() => rows(renderer.root.find((n) => n.props.role === 'menu'))[1].props.onClick());
    assert.equal(calls.at(-1), 'launch:w1:claude:g1');
    await act(async () => { plus[0].props.onClick({ stopPropagation() {} }); await settle(); });
    act(() => renderer.root.find((n) => n.props['data-configure-agent'] === 'codex').props.onClick());
    assert.deepEqual(dialog?.surfaces, { codex: 'terminal', claude: 'chat' });
    act(() => renderer.unmount());
    // A pane with no terminals (another door): every row starts a chat.
    const bare = await openMenu(recorder().lifecycle, target('w1'));
    const bareMenu = bare.renderer.root.find((n) => n.props.role === 'menu');
    assert.deepEqual(rows(bareMenu).map((r) => r.props['data-surface']), ['chat', 'chat']);
    act(() => bare.renderer.unmount());
  } finally {
    net.restore();
  }
});

test('an engine without defaultAgent: Orca’s own fallback (the first in its order) takes the shortcut', async () => {
  const net = stubFetch(() => json({ worktreeId: 'w2', agents: ['opencode', 'codex', 'claude'] }));
  try {
    const { renderer } = await openMenu(recorder().lifecycle, target('w2'));
    const menu = renderer.root.find((n) => n.props.role === 'menu');
    assert.deepEqual(rows(menu).map(text), [`Claude ${NEW_AGENT_SHORTCUT}`, 'Codex', 'OpenCode']);
    act(() => renderer.unmount());
  } finally {
    net.restore();
  }
});

test('no agents: Orca’s "No agents detected"; a failed read: one quiet line, the reason on hover', async () => {
  const empty = stubFetch(() => json({ worktreeId: 'w3', agents: [], defaultAgent: null }));
  try {
    const { renderer } = await openMenu(recorder().lifecycle, target('w3'));
    const menu = renderer.root.find((n) => n.props.role === 'menu');
    assert.equal(rows(menu).length, 0);
    assert.match(text(menu), /No agents detected/);
    act(() => renderer.unmount());
  } finally {
    empty.restore();
  }
  const down = stubFetch(() => json({ error: 'Orca is not running.' }, 503));
  try {
    const { renderer } = await openMenu(recorder().lifecycle, target('w4'));
    const note = renderer.root.find((n) => n.props.role === 'menuitem' && n.props['aria-disabled'] === 'true' && n.props.title);
    assert.equal(note.props.title, 'Orca is not running.');
    assert.match(text(note), /Couldn’t list agents for this workspace/);
    act(() => renderer.unmount());
  } finally {
    down.restore();
  }
});

test('the provider’s launch: one start per pane, then the tree, then the chat opens in that pane; a refusal says why', async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let refused = false;
  const net = stubFetch((url) => {
    if (url !== '/api/workspaces/start') return json({});
    if (refused) return json({ ok: false, error: "'grok' cannot start a chat in this workspace." }, 400);
    return json({ ok: true, sessionId: 'codex_new' });
  });
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string, init?: RequestInit) => { await gate; return realFetch(url, init); }) as typeof fetch;
  try {
    let flows!: ChatLifecycle;
    function Grab() {
      flows = useChatLifecycle()!;
      return null;
    }
    const opened: string[] = [];
    let refreshed = 0;
    let renderer!: TestRenderer.ReactTestRenderer;
    act(() => {
      renderer = TestRenderer.create(
        <ChatLifecycleProvider chatState={() => 'done'} onClosed={() => {}} onOpened={(id, groupId) => opened.push(`${id}@${groupId}`)}
          refreshTree={async () => { refreshed += 1; }}>
          <Grab />
        </ChatLifecycleProvider>,
        NODES,
      );
    });
    act(() => {
      flows.launch!(target('w5'), 'codex');
      flows.launch!(target('w5'), 'codex'); // a second press while the first runs
    });
    assert.equal(flows.launching?.has('g1'), true);
    await act(async () => { release(); await settle(); });
    assert.deepEqual(net.calls, ['POST /api/workspaces/start {"worktree":"w5","agent":"codex"}']);
    assert.equal(refreshed, 1);
    assert.deepEqual(opened, ['codex_new@g1']);
    assert.equal(flows.launching?.has('g1'), false);

    refused = true;
    await act(async () => { flows.launch!(target('w5'), 'grok'); await settle(); });
    assert.deepEqual(opened, ['codex_new@g1']);
    const toast = renderer.root.find((n) => n.props.role === 'status');
    assert.match(text(toast), /cannot start a chat in this workspace/);
    act(() => renderer.unmount());
  } finally {
    globalThis.fetch = realFetch;
    net.restore();
  }
});

test('tab.new (⌘⌥T) starts the default agent’s chat for the focused pane, and does nothing without one', async () => {
  const net = stubFetch(() => json({ worktreeId: 'w6', agents: ['claude', 'codex'], defaultAgent: 'codex' }));
  const { surfaceActions } = await import('@elmo/surface/actions');
  try {
    const { calls, lifecycle } = recorder();
    let where: NewChatTarget | null = target('w6');
    function Shortcut() {
      useNewChatShortcut(where);
      return null;
    }
    let renderer!: TestRenderer.ReactTestRenderer;
    act(() => {
      renderer = TestRenderer.create(<LifecycleContext.Provider value={lifecycle}><Shortcut /></LifecycleContext.Provider>);
    });
    const run = async () => {
      let answer!: { ok: boolean };
      await act(async () => {
        answer = await surfaceActions.execute({ operation: 'invoke', action: 'tab.new', arguments: {}, origin: 'page' });
        await settle();
      });
      return answer;
    };
    assert.equal((await run()).ok, true);
    assert.deepEqual(calls, ['launch:w6:codex:g1']);
    where = null;
    act(() => renderer.update(<LifecycleContext.Provider value={lifecycle}><Shortcut /></LifecycleContext.Provider>));
    assert.equal((await run()).ok, false, 'no focused pane: the key is left alone');
    assert.deepEqual(calls, ['launch:w6:codex:g1']);
    act(() => renderer.unmount());
    const after = await surfaceActions.execute({ operation: 'discover' });
    assert.ok(!JSON.stringify(after).includes('"tab.new"'), 'gone with its pane');
  } finally {
    net.restore();
  }
});

test('the strip draws the host’s "+" right after its tabs, before its actions', () => {
  let renderer!: TestRenderer.ReactTestRenderer;
  const edges = {
    touchesTopEdge: true, touchesRightEdge: true, touchesLeftEdge: true, touchesBottomEdge: true,
    suppressLeftBorder: false, suppressRightBorder: false, suppressBottomBorder: false,
  };
  act(() => {
    renderer = TestRenderer.create(
      <TabGroupPanel groupId="g1" tabs={[{ id: 'codex_a', title: 'A', agent: 'codex', glyph: null }]} activeTabId="codex_a"
        isFocused hasSplitGroups={false} edges={edges} onActivateTab={() => {}} onCloseTab={() => {}}
        actions={<span data-probe="actions" />} newTab={<span data-probe="plus" />}>
        <div />
      </TabGroupPanel>,
      NODES,
    );
  });
  const plus = renderer.root.find((n) => n.props['data-probe'] === 'plus');
  const surface = plus.parent!;
  const kids = surface.children as TestRenderer.ReactTestInstance[];
  assert.equal(kids.length, 2);
  assert.ok(kids[0].findAll((n) => n.props.role === 'tablist').length === 1, 'the tabs come first');
  assert.equal(kids[1], plus);
  assert.equal(surface.findAll((n) => n.props['data-probe'] === 'actions').length, 0, 'the actions sit outside, at the end');
  act(() => renderer.unmount());
});
