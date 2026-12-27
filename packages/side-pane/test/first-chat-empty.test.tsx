// An app with no chat yet (Grok Build connected, and no way to a new chat): its panel says "No chats yet" with
// one New chat button, which opens New chat in the folder the app's tree names (`start`, the Fire folder). Not for Orca,
// not for an app that can't start chats, not once it has a chat, and not while filtering.
import assert from 'node:assert/strict';
import test from 'node:test';

import { register } from 'node:module';
import { pathToFileURL } from 'node:url';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

import type { ChatLifecycle } from '@elmo/chat-lifecycle/lifecycle-context.ts';
import type { NewChatTarget } from '@elmo/chat-lifecycle/NewChatDialog.tsx';
import type { OrcaTree } from '@elmo/orca-client/orca-tree.ts';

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
const { LifecycleContext } = await import('@elmo/chat-lifecycle/lifecycle-context.ts');
const { pickHome, ORCA_HOME } = await import('@elmo/orca-client/homes.ts');
const { setOffers } = await import('@elmo/orca-client/offers.ts');
const { fetchTree } = await import('@elmo/orca-client/orca-tree.ts');

const START = { worktreeId: 'cursor~/tmp/Fire', name: 'Fire', path: '/tmp/Fire' };
const EMPTY: OrcaTree = { capturedAt: 0, selected: null, projects: [], start: START };
const ONE_CHAT: OrcaTree = {
  ...EMPTY,
  projects: [{ id: 'cursor~/tmp/Fire', name: 'Fire', lastActiveAt: 1, workspaces: [{
    id: 'cursor~/tmp/Fire', name: 'Fire', status: null, lastActivityAt: null, unread: false, pinned: false,
    unregistered: false, closed: [], children: [],
    chats: [{ sessionId: 'cursor~me-1', title: 'New chat', agent: 'cursor', state: 'idle', background: false,
              outcome: null, lastActiveAt: 1, selectable: true, home: 'cursor' }],
  }] }],
} as unknown as OrcaTree;

function panel(tree: OrcaTree) {
  const started: NewChatTarget[] = [];
  const lifecycle: ChatLifecycle = {
    requestClose: () => {}, reopen: () => {}, openInOrca: () => {}, pending: new Set(),
    startIn: (target) => started.push(target), notify: () => {},
  };
  let r!: TestRenderer.ReactTestRenderer;
  act(() => {
    r = TestRenderer.create(
      <LifecycleContext.Provider value={lifecycle}>
        <OrcaPanel tree={tree} error={null} selectedId={null} onSelect={() => {}} />
      </LifecycleContext.Provider>,
    );
  });
  const empty = () => r.root.findAll((n) => n.props['data-first-chat'] === '')[0];
  const press = () => act(() => empty().findByType('button').props.onClick({ currentTarget: { blur() {} } }));
  return { r, empty, press, started };
}

test('an app with no chat yet: "No chats yet" and New chat, which opens New chat in its Fire folder', () => {
  act(() => pickHome('cursor'));
  setOffers([{ id: 'cursor', state: 'connected', switchedOn: ['see', 'drive', 'start'] }]);
  const p = panel(EMPTY);
  const words = p.empty().findAll((n) => typeof n.children?.[0] === 'string').map((n) => n.children[0]);
  assert.deepEqual(words, ['No chats yet', 'New chat']);
  p.press();
  assert.deepEqual(p.started, [{ ...START, app: 'cursor' }]);
  act(() => p.r.unmount());
  act(() => pickHome(ORCA_HOME));
});

test('no "No chats yet" once it has a chat, for an app that can\'t start chats, or for Orca', () => {
  act(() => pickHome('cursor'));
  setOffers([{ id: 'cursor', state: 'connected', switchedOn: ['see', 'drive', 'start'] }]);
  let p = panel(ONE_CHAT);
  assert.equal(p.empty(), undefined);
  act(() => p.r.unmount());
  setOffers([{ id: 'cursor', state: 'connected', switchedOn: ['see'] }]);
  p = panel(EMPTY);
  assert.equal(p.empty(), undefined);
  act(() => p.r.unmount());
  act(() => pickHome(ORCA_HOME));
  p = panel({ capturedAt: 0, selected: null, projects: [] });
  assert.equal(p.empty(), undefined);
  act(() => p.r.unmount());
});

test("the app's tree carries its start place to the page; Orca's tree has none", async () => {
  const answer = (body: object) => async () => new Response(JSON.stringify(body), { status: 200 });
  const app = await fetchTree(answer({ capturedAt: 5, selected: null, projects: [], start: START }), 'cursor');
  assert.deepEqual(app.start, START);
  const orca = await fetchTree(answer({ capturedAt: 5, selected: null, projects: [], start: START }));
  assert.equal(orca.start, undefined);
});
