// An app that keeps several agents of its own (Hermes' profiles) shows each as a workspace, as Orca's worktrees: one
// heading, a row per profile with its chats, and the row's + opens New chat on that profile. A profile with no chat yet
// keeps its row (`keep`), so its + can start the first; a workspace without `keep` and no chat stays hidden, as Orca's.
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

const space = (id: string, name: string, chats: object[], keep?: boolean) => ({
  id: `hermes~group/${id}`, name, status: null, lastActivityAt: null, unread: false, pinned: false,
  unregistered: false, closed: [], children: [], chats, ...(keep ? { keep } : {}),
});
const chat = (id: string, title: string) => ({ sessionId: `hermes~${id}`, title, agent: 'hermes', state: 'idle',
  background: false, outcome: null, lastActiveAt: Date.now(), selectable: true, home: 'hermes' });
const TREE = {
  capturedAt: 0, selected: null,
  projects: [{ id: 'hermes~x-fire-groups:hermes', name: 'Profiles', lastActiveAt: 1, workspaces: [
    space('default', 'default', [chat('a', 'Plan the week')], true),
    space('inanna', 'inanna', [], true),
    space('gone', 'gone', []),
  ] }],
} as unknown as OrcaTree;

test("each profile is a workspace row; one with no chat keeps its row and its + opens New chat on it", () => {
  act(() => pickHome('hermes'));
  setOffers([{ id: 'hermes', state: 'connected', switchedOn: ['see', 'drive', 'start'] }]);
  const started: NewChatTarget[] = [];
  const lifecycle: ChatLifecycle = {
    requestClose: () => {}, reopen: () => {}, openInOrca: () => {}, pending: new Set(),
    startIn: (target) => started.push(target), notify: () => {},
  };
  let r!: TestRenderer.ReactTestRenderer;
  act(() => {
    r = TestRenderer.create(
      <LifecycleContext.Provider value={lifecycle}>
        <OrcaPanel tree={TREE} error={null} selectedId={null} onSelect={() => {}} />
      </LifecycleContext.Provider>,
    );
  });
  const plus = r.root.findAll((n) => n.type === 'button' && typeof n.props['aria-label'] === 'string'
    && n.props['aria-label'].startsWith('New chat in '));
  assert.deepEqual(plus.map((b) => b.props['aria-label']), ['New chat in default', 'New chat in inanna']);
  act(() => plus[1].props.onClick({ stopPropagation() {}, currentTarget: { blur() {} } }));
  assert.equal(started[0]?.worktreeId, 'hermes~group/inanna');
  act(() => r.unmount());
  act(() => pickHome(ORCA_HOME));
});
