// A new chat in any folder: the panel head carries Orca's folder-plus "Add project" (its sidebar head's), which
// opens New chat on "Add a project" for the app picked on the rail. Another app that can't start a chat keeps it and
// says the app's own reason, as the tab strip's "+" does; with neither, there is no button.
import assert from 'node:assert/strict';
import test from 'node:test';

import { register } from 'node:module';
import { pathToFileURL } from 'node:url';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

import type { ChatLifecycle } from '@elmo/chat-lifecycle/lifecycle-context.ts';
import type { NewChatTarget } from '@elmo/chat-lifecycle/NewChatDialog.tsx';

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

function panel() {
  const started: NewChatTarget[] = [];
  const said: string[] = [];
  const lifecycle: ChatLifecycle = {
    requestClose: () => {}, reopen: () => {}, openInOrca: () => {}, pending: new Set(),
    startIn: (target) => started.push(target), notify: (text) => said.push(text),
  };
  let r!: TestRenderer.ReactTestRenderer;
  act(() => {
    r = TestRenderer.create(
      <LifecycleContext.Provider value={lifecycle}>
        <OrcaPanel tree={{ capturedAt: 0, selected: null, projects: [] }} error={null} selectedId={null} onSelect={() => {}} />
      </LifecycleContext.Provider>,
    );
  });
  const button = () => r.root.findAll((n) => n.type === 'button' && n.props['data-add-project-head'] === '')[0];
  const press = () => act(() => button().props.onClick({ currentTarget: { blur() {} } }));
  return { r, button, press, started, said };
}

test('Orca: the panel head\'s "Add project" opens New chat on Add a project, for Orca', () => {
  act(() => pickHome(ORCA_HOME));
  const p = panel();
  assert.equal(p.button().props['aria-label'], 'Add project');
  p.press();
  assert.deepEqual(p.started, [{ worktreeId: '', name: '', path: null, app: ORCA_HOME }]);
  act(() => p.r.unmount());
});

test("another app: its own folder when it starts chats; its reason when it can't; no button with neither", () => {
  act(() => pickHome('codex'));
  setOffers([{ id: 'codex', state: 'connected', switchedOn: ['see', 'drive', 'start'] }]);
  let p = panel();
  p.press();
  assert.deepEqual(p.started.map((t) => t.app), ['codex']);
  act(() => p.r.unmount());
  setOffers([{ id: 'codex', state: 'connected', switchedOn: ['see'], notOffered: { start: "Codex can't open a chat from outside." } }]);
  p = panel();
  assert.equal(p.button().props['aria-disabled'], true);
  p.press();
  assert.deepEqual(p.started, []);
  assert.deepEqual(p.said, ["Codex can't open a chat from outside."]);
  act(() => p.r.unmount());
  setOffers([{ id: 'codex', state: 'connected', switchedOn: ['see'] }]);
  p = panel();
  assert.equal(p.button(), undefined);
  act(() => p.r.unmount());
  act(() => pickHome(ORCA_HOME));
});
