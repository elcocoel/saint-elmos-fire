// Delete in a chat's menu comes from the app's own commands: there for an app that deletes chats, asked first, and sent
// only by the user's yes. An app without it, and Orca's own chats, have no such row.
import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';
import { pathToFileURL } from 'node:url';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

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
scope.HTMLElement ??= class {};
scope.HTMLDialogElement ??= class {};
scope.document = { activeElement: null, addEventListener() {}, removeEventListener() {}, querySelector: () => null, body: {
  getBoundingClientRect: () => ({ top: 0, bottom: 0, left: 0, right: 0 }), focus() {} } };
scope.CSS ??= { escape: (value: string) => value };

const { ChatLifecycleProvider, useChatLifecycle } = await import('../src/ChatLifecycle.tsx');

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
const textOf = (node: TestRenderer.ReactTestInstance): string =>
  node.children.map((c) => (typeof c === 'string' ? c : textOf(c))).join('');

test('an app that deletes chats has Delete in the menu, and it is sent after a yes', async () => {
  const before = scope.fetch;
  const sent: unknown[] = [];
  scope.fetch = async (path: string, init?: RequestInit) => {
    if (path === '/api/commands' && init?.method === 'POST') {
      sent.push(JSON.parse(String(init.body)));
      return Response.json({ ok: true, result: { deleted: true } });
    }
    if (!path.startsWith('/api/commands?')) return Response.json({});
    const home = new URLSearchParams(path.split('?')[1]).get('home');
    return Response.json({ result: { commands: home === 'notes' ? [{ name: 'chats.notes.delete', support: { state: 'supported' } }] : [] } });
  };
  let api: ReturnType<typeof useChatLifecycle> = null;
  function Grab() { api = useChatLifecycle(); return null; }
  let refreshed = 0;
  const node = { getBoundingClientRect: () => ({ top: 4, bottom: 28, left: 600, right: 624, width: 24, height: 24 }), style: {},
    querySelector: () => null, querySelectorAll: () => [], focus() {}, contains: () => false, addEventListener() {}, removeEventListener() {} };
  let view!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    view = TestRenderer.create(<ChatLifecycleProvider chatState={() => null} chatTitle={() => 'Tide log'} refreshTree={async () => { refreshed += 1; }} onOpened={() => {}} onClosed={() => {}}><Grab /></ChatLifecycleProvider>,
      { createNodeMock: () => node });
  });
  const rows = () => view.root.findAllByProps({ role: 'menuitem' }).filter((row) => row.type === 'button');
  const open = async (id: string) => {
    await act(async () => { api!.openChatMenu!(id, { x: 10, y: 10 }); });
    await act(async () => { await settle(); });
  };
  try {
    await open('other~chat');
    assert.ok(!rows().some((row) => textOf(row) === 'Delete'), 'an app without it');
    await open('3f1a');
    assert.ok(!rows().some((row) => textOf(row) === 'Delete'), "Orca's own chats");
    await open('notes~chat');
    await act(async () => { rows().find((row) => textOf(row) === 'Delete')!.props.onClick({ stopPropagation() {}, currentTarget: { blur() {} } }); });
    assert.deepEqual(sent, [], 'asked first');
    const question = view.root.findByProps({ role: 'alertdialog' });
    assert.ok(textOf(question).startsWith('Delete “Tide log”?'));
    const yes = question.findAllByType('button').find((button) => textOf(button) === 'Delete')!;
    assert.equal(yes.props['data-surface-human-only'], '', "an agent's click never answers it");
    await act(async () => { yes.props.onClick(); await settle(); });
    assert.deepEqual(sent, [{ operation: 'invoke', action: 'chats.notes.delete', target: { home: 'notes', kind: 'chat', id: 'notes~chat' }, arguments: {} }]);
    assert.equal(refreshed, 1);
  } finally {
    await act(async () => view.unmount());
    scope.fetch = before;
  }
});
