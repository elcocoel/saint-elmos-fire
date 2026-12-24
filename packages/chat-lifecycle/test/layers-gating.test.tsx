// Every layer for any app: a chat's controls show only what its app offers.
// Orca's own chats and workspaces (bare ids) keep every control; another app's (`<home>~<id>`) get the "+" only when
// that app offers new chats (start), "Stop and close" only with close and reopen (closeReopen), and never Orca's own
// workspace menu (Archive / Delete in Orca). What an app offers comes from GET /api/homes (offers.ts).
import assert from 'node:assert/strict';
import test from 'node:test';

import { register } from 'node:module';
import { pathToFileURL } from 'node:url';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

import type { ChatLifecycle } from '../src/lifecycle-context.ts';
import type { NewChatTarget } from '../src/NewChatDialog.tsx';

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
scope.window = { innerWidth: 1440, innerHeight: 900, addEventListener() {}, removeEventListener() {} };
scope.document = { activeElement: null, addEventListener() {}, removeEventListener() {}, querySelector: () => null };
scope.CSS ??= { escape: (value: string) => value };

const { TabBarNewChat } = await import('../src/orca/components/tab-bar/TabBarNewChat.tsx');
const { WorkspaceActions } = await import('../src/PanelPieces.tsx');
const { LifecycleContext } = await import('../src/lifecycle-context.ts');
const { ChatLifecycleProvider, useChatLifecycle } = await import('../src/ChatLifecycle.tsx');
const { setOffers } = await import('@elmo/orca-client/offers.ts');

const NODES = {
  createNodeMock: () => ({
    getBoundingClientRect: () => ({ top: 4, bottom: 28, left: 600, right: 624, width: 24, height: 24 }),
    querySelector: () => null, querySelectorAll: () => [], focus() {}, contains: () => false,
    addEventListener() {}, removeEventListener() {}, scrollLeft: 0, clientWidth: 0, clientLeft: 0,
  }),
};

const lifecycle: ChatLifecycle = {
  requestClose: () => {}, reopen: () => {}, startIn: () => {}, launch: () => {}, launching: new Set(),
  openInOrca: () => {}, pending: new Set(),
};
const target = (worktreeId: string): NewChatTarget => ({ worktreeId, name: 'w', path: null, preferAgent: 'codex', groupId: 'g1' });
const workspace = (id: string) => ({ id, name: 'w', status: null, lastActivityAt: null, unread: false, pinned: false,
  unregistered: false, chats: [], closed: [], children: [] });

function render(node: React.ReactElement) {
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => { renderer = TestRenderer.create(<LifecycleContext.Provider value={lifecycle}>{node}</LifecycleContext.Provider>, NODES); });
  return renderer;
}
const buttons = (r: TestRenderer.ReactTestRenderer, label: RegExp) =>
  r.root.findAll((n) => n.type === 'button' && label.test(String(n.props['aria-label'] ?? '')));

test("the tab strip's + : always on Orca's chats; on another app's only when it offers new chats", () => {
  setOffers([{ id: 'codex', state: 'connected', switchedOn: ['see', 'drive'] }]);
  for (const [where, shown] of [['r1::/x/fire', true], ['codex~/x/project', false]] as const) {
    const r = render(<TabBarNewChat target={target(where)} />);
    assert.equal(r.root.findAll((n) => n.type === 'button' && n.props['data-tab-new-button'] === '').length, shown ? 1 : 0, where);
    act(() => r.unmount());
  }
  setOffers([{ id: 'codex', state: 'connected', switchedOn: ['see', 'drive', 'start'] }]);
  const r = render(<TabBarNewChat target={target('codex~/x/project')} />);
  assert.equal(r.root.findAll((n) => n.type === 'button' && n.props['data-tab-new-button'] === '').length, 1, 'start switched on');
  act(() => r.unmount());
});

test("a workspace row: Orca's keeps + and its menu; another app's gets + with start, and never Orca's menu", () => {
  setOffers([{ id: 'codex', state: 'connected', switchedOn: ['see', 'start'] }]);
  let r = render(<WorkspaceActions workspace={workspace('r1::/x/fire')} />);
  assert.equal(buttons(r, /^New chat in/).length, 1);
  assert.equal(buttons(r, /^More for/).length, 1, "Orca's Archive / Delete menu");
  act(() => r.unmount());
  r = render(<WorkspaceActions workspace={workspace('codex~/x/project')} />);
  assert.equal(buttons(r, /^New chat in/).length, 1, 'the app offers new chats');
  assert.equal(buttons(r, /^More for/).length, 0, "Archive / Delete in Orca isn't another app's");
  act(() => r.unmount());
  setOffers([{ id: 'codex', state: 'connected', switchedOn: ['see'] }]);
  r = render(<WorkspaceActions workspace={workspace('codex~/x/project')} />);
  assert.equal(r.root.findAll((n) => n.type === 'button').length, 0, 'nothing to offer: no actions at all');
  act(() => r.unmount());
});

test("a chat's menu: Stop and close on Orca's chats, and on another app's only with close and reopen", () => {
  let api: ReturnType<typeof useChatLifecycle> = null;
  function Grab() {
    api = useChatLifecycle();
    return null;
  }
  const menuLabels = (r: TestRenderer.ReactTestRenderer) =>
    r.root.findAll((n) => n.type === 'button' && n.props.role === 'menuitem').map((n) => n.findAll((c) => typeof c.children?.[0] === 'string').map((c) => c.children.join('')).join(''));
  const open = (sessionId: string) => {
    let r!: TestRenderer.ReactTestRenderer;
    act(() => { r = TestRenderer.create(<ChatLifecycleProvider chatState={() => 'idle'} onClosed={() => {}} onOpened={() => {}} refreshTree={async () => {}}><Grab /></ChatLifecycleProvider>, NODES); });
    act(() => api?.openChatMenu?.(sessionId, { x: 10, y: 10 }));
    return r;
  };
  setOffers([{ id: 'codex', state: 'connected', switchedOn: ['see', 'drive'] }]);
  let r = open('claude_abc');
  assert.ok(menuLabels(r).some((l) => l.includes('Stop and close')), "Orca's chat");
  act(() => r.unmount());
  r = open('codex~t1');
  assert.ok(!menuLabels(r).some((l) => l.includes('Stop and close')), 'the app has no close');
  assert.ok(menuLabels(r).some((l) => l.includes('Hide')), 'hiding is always the engine’s');
  act(() => r.unmount());
  setOffers([{ id: 'codex', state: 'connected', switchedOn: ['see', 'drive', 'closeReopen'] }]);
  r = open('codex~t1');
  assert.ok(menuLabels(r).some((l) => l.includes('Stop and close')), 'close and reopen switched on');
  act(() => r.unmount());
});

// ── a new chat is core: an app that can't start one keeps the + and says why ──

const notifying = () => {
  const said: string[] = [];
  const started: string[] = [];
  const flows: ChatLifecycle = { ...lifecycle, notify: (text: string) => said.push(text), startIn: (t) => started.push(t.worktreeId),
    launch: (t) => started.push(`launch:${t.worktreeId}`) };
  return { flows, said, started };
};
function renderWith(flows: ChatLifecycle, node: React.ReactElement) {
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => { renderer = TestRenderer.create(<LifecycleContext.Provider value={flows}>{node}</LifecycleContext.Provider>, NODES); });
  return renderer;
}

test("an app that can't start a chat keeps the tab strip's + : a click says its reason and starts nothing", () => {
  setOffers([{ id: 'hermes', state: 'connected', switchedOn: ['see', 'drive'], notOffered: { start: "Hermes can't open a chat from outside." } }]);
  const { flows, said, started } = notifying();
  const r = renderWith(flows, <TabBarNewChat target={target('hermes~/x/project')} />);
  const plus = r.root.findAll((n) => n.type === 'button' && n.props['data-tab-new-button'] === '');
  assert.equal(plus.length, 1, 'the + stays: a new chat is core');
  assert.equal(plus[0].parent?.props.label, "Hermes can't open a chat from outside.");
  act(() => plus[0].props.onClick({ stopPropagation() {} }));
  assert.deepEqual(said, ["Hermes can't open a chat from outside."]);
  assert.deepEqual(started, []);
  assert.equal(r.root.findAll((n) => n.props.role === 'menu').length, 0, 'no agent menu');
  act(() => r.unmount());
});

test("a workspace row of an app that can't start a chat keeps its + and says why", () => {
  setOffers([{ id: 'hermes', state: 'connected', switchedOn: ['see'], notOffered: { start: "Hermes can't open a chat from outside." } }]);
  const { flows, said, started } = notifying();
  const r = renderWith(flows, <WorkspaceActions workspace={workspace('hermes~/x/project')} />);
  const plus = buttons(r, /^New chat in/);
  assert.equal(plus.length, 1);
  assert.equal(plus[0].parent?.props.label, "Hermes can't open a chat from outside.");
  act(() => plus[0].props.onClick({ stopPropagation() {}, currentTarget: { blur() {} } }));
  assert.deepEqual(said, ["Hermes can't open a chat from outside."]);
  assert.deepEqual(started, []);
  act(() => r.unmount());
});

test('the New chat dialog asks for no models when the app offers no model choice', async () => {
  const { NewChatDialog } = await import('../src/NewChatDialog.tsx');
  const calls: string[] = [];
  const real = globalThis.fetch;
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    calls.push(`${init?.method ?? 'GET'} ${url}${init?.body ? ` ${init.body}` : ''}`);
    if (url.startsWith('/api/workspaces/agents')) return new Response(JSON.stringify({ agents: ['hermes'], defaultAgent: null }));
    return new Response(JSON.stringify({ ok: true, sessionId: 'hermes~new' }));
  }) as typeof fetch;
  try {
    setOffers([{ id: 'hermes', state: 'connected', switchedOn: ['see', 'drive', 'start'], notOffered: { models: 'One model only.' } }]);
    let r!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      r = TestRenderer.create(<NewChatDialog target={target('hermes~/x/project')} onClose={() => {}} onStarted={() => {}} />, NODES);
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    assert.ok(!calls.some((c) => c.includes('/api/workspaces/models')), 'no model list asked for');
    const text = r.root.findAll((n) => typeof n.children?.[0] === 'string').map((n) => n.children.join('')).join(' ');
    assert.ok(!text.includes('Loading models'), 'and none waited for');
    const go = r.root.findAll((n) => n.type === 'button' && typeof n.props.className === 'string' && n.props.className.includes('fm-handoff-button--primary'))[0];
    assert.equal(go.props.disabled, false, 'Start is ready once the agent is known');
    await act(async () => { await go.props.onClick(); await new Promise((resolve) => setTimeout(resolve, 10)); });
    const start = calls.find((c) => c.startsWith('POST /api/workspaces/start')) ?? '';
    assert.match(start, /"model":null/, "the app's own default model");
    act(() => r.unmount());
  } finally {
    globalThis.fetch = real;
  }
});

test('an app that has named no model yet gets no empty model list in the New chat dialog', async () => {
  const { NewChatDialog } = await import('../src/NewChatDialog.tsx');
  const real = globalThis.fetch;
  let models: unknown[] = [];
  globalThis.fetch = (async (url: string) => new Response(JSON.stringify(url.startsWith('/api/workspaces/agents')
    ? { agents: ['cursor'], defaultAgent: null } : { models }))) as typeof fetch;
  try {
    setOffers([{ id: 'cursor', state: 'connected', switchedOn: ['see', 'drive', 'start', 'models'] }]);
    for (const [list, shown] of [[[], false], [[{ id: 'm', label: 'M', efforts: [], isDefault: true }], true]] as const) {
      models = [...list];
      let r!: TestRenderer.ReactTestRenderer;
      await act(async () => {
        r = TestRenderer.create(<NewChatDialog target={target('cursor~/x/project')} onClose={() => {}} onStarted={() => {}} />, NODES);
        await new Promise((resolve) => setTimeout(resolve, 30));
      });
      const labels = r.root.findAll((n) => n.type === 'span' && n.props.className === 'fm-handoff-label').map((n) => n.children.join(''));
      assert.equal(labels.includes('Model'), shown);
      const go = r.root.findAll((n) => n.type === 'button' && String(n.props.className).includes('fm-handoff-button--primary'))[0];
      assert.equal(go.props.disabled, false, 'and the chat can start');
      act(() => r.unmount());
    }
  } finally {
    globalThis.fetch = real;
  }
});
