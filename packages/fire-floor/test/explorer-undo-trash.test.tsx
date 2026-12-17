// Undo of a new or copied item in the file list puts it in the workspace's Trash, with whatever was written in it since,
// and Redo brings that same item back. The real explorer over a workspace held in memory; nothing touches a disk.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire, register } from 'node:module';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

import React from 'react';
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

const reactDom = pathToFileURL(createRequire(import.meta.url).resolve('react-dom')).href;
register(
  'data:text/javascript,' +
    encodeURIComponent(
      `export async function resolve(specifier, context, next) { return specifier === 'react-dom' ? { url: 'data:text/javascript,' + encodeURIComponent("import RD from '${reactDom}'; export const createPortal = (children) => children; export const flushSync = RD.flushSync; export default { ...RD, createPortal };"), shortCircuit: true } : next(specifier, context); }` +
        "export async function load(url, context, next) { return url.endsWith('.css') ? { format: 'module', source: 'export default {};', shortCircuit: true } : next(url, context); }",
    ),
);

const scope = globalThis as Record<string, unknown>;
const events = new EventTarget();
scope.IS_REACT_ACT_ENVIRONMENT = true;
scope.window = globalThis;
scope.addEventListener = events.addEventListener.bind(events);
scope.removeEventListener = events.removeEventListener.bind(events);
scope.dispatchEvent = events.dispatchEvent.bind(events);
scope.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
scope.sessionStorage = scope.localStorage;
scope.location = { origin: 'http://127.0.0.1:8848', protocol: 'http:', host: '127.0.0.1:8848', href: 'http://127.0.0.1:8848/', search: '' };
scope.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
scope.requestAnimationFrame ??= (fn: () => void) => setTimeout(fn, 0);
scope.cancelAnimationFrame ??= (id: number) => clearTimeout(id);
scope.HTMLElement = class {};
class Observer { observe() {} unobserve() {} disconnect() {} }
scope.ResizeObserver = Observer;
scope.MutationObserver = Observer;
scope.document = Object.assign(new EventTarget(), {
  documentElement: { dataset: {}, style: {} }, getElementById: () => null, querySelector: () => null, querySelectorAll: () => [],
  visibilityState: 'visible', activeElement: null, body: { dataset: {} },
});
class FakeEventSource { onmessage = null; addEventListener() {} removeEventListener() {} close() {} }
scope.EventSource = FakeEventSource;

// ── a workspace in memory: path → text, or null for a folder ────────────────
const files = new Map<string, string | null>();
const parentOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf('/')));
const deleted: string[] = [];
const commands: Record<string, (args: any) => unknown> = {
  'files.readDir': ({ relativePath }) => [...files].filter(([path]) => parentOf(path) === relativePath && path !== relativePath)
    .map(([path, text]) => ({ name: path.slice(path.lastIndexOf('/') + 1), isDirectory: text === null })),
  'files.createFile': ({ relativePath }) => { if (files.has(relativePath)) throw new Error('exists'); files.set(relativePath, ''); },
  'files.createDirNoClobber': ({ relativePath }) => { if (files.has(relativePath)) throw new Error('exists'); files.set(relativePath, null); },
  'files.write': ({ relativePath, content }) => { files.set(relativePath, content); },
  'files.workspaceRead': ({ relativePath }) => ({ content: files.get(relativePath) }),
  'files.copy': ({ sourceRelativePath, destinationRelativePath }) => { files.set(destinationRelativePath, files.get(sourceRelativePath)!); },
  'files.rename': ({ oldRelativePath, newRelativePath }) => {
    if (!files.has(oldRelativePath) || files.has(newRelativePath)) throw new Error('refused');
    for (const [path, text] of [...files]) if (path === oldRelativePath || path.startsWith(oldRelativePath + '/')) {
      files.delete(path); files.set(newRelativePath + path.slice(oldRelativePath.length), text);
    }
  },
  'files.delete': ({ relativePath }) => { deleted.push(relativePath); for (const path of [...files.keys()]) if (path === relativePath || path.startsWith(relativePath + '/')) files.delete(path); },
  'files.pathsExist': ({ relativePaths }) => relativePaths.map((path: string) => ({ exists: files.has(path) })),
};
scope.fetch = async (url: string, init?: { body?: string }) => {
  const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } });
  if (!url.startsWith('/api/commands')) return json({ entities: [] });
  const { action, arguments: args } = JSON.parse(init!.body!);
  if (!commands[action]) return json({ ok: false });
  try { return json({ ok: true, result: { view: commands[action](args) ?? {} } }); } catch { return json({ ok: false }); }
};

const { WorkspaceExplorer } = await import('../src/WorkspaceExplorer.tsx');
const description = JSON.parse(readFileSync(new URL('../../saint-elmo-contract/world/homes/orca/explorer.json', import.meta.url), 'utf8'));
const settle = () => act(async () => { for (let i = 0; i < 12; i++) await new Promise((resolve) => setTimeout(resolve, 0)); });
const words = (node: ReactTestInstance | string): string => typeof node === 'string' ? node : node.children.map(words).join('');
const anchor = { focus() {}, isConnected: true, getBoundingClientRect: () => ({ left: 0, top: 0, right: 0, bottom: 0 }), closest: () => null };

async function openExplorer() {
  files.clear();
  deleted.length = 0;
  let view!: TestRenderer.ReactTestRenderer;
  const Explorer = WorkspaceExplorer as React.ComponentType<any>;
  await act(async () => {
    view = TestRenderer.create(<Explorer workspace={{ id: 'folder:scratch', name: 'scratch', kind: 'folder', path: '/scratch' }}
      section={{ id: 'workspace-files' }} description={description} />, { createNodeMock: () => ({ focus() {}, contains: () => false, querySelector: () => null, style: {}, getBoundingClientRect: anchor.getBoundingClientRect }) });
  });
  await settle();
  const root = view.root;
  const menu = async (label: string) => {
    await act(async () => { root.findByProps({ 'aria-label': 'Workspace files' }).props.onContextMenu({ preventDefault() {}, stopPropagation() {}, clientX: 0, clientY: 0, currentTarget: anchor, target: anchor }); });
    const item = root.findAll((node) => Array.isArray(node.props.menu?.items))[0].props.menu.items.find((each: any) => each.label === label);
    await act(async () => { root.findAll((node) => Array.isArray(node.props.menu?.items))[0].props.close(); });
    if (!item) return false;
    await act(async () => { item.action(); });
    await settle();
    return true;
  };
  const create = async (kind: string, name: string) => {
    await menu(kind);
    const form = () => root.findByProps({ className: 'fm-explorer-edit' });
    await act(async () => { form().findByType('input').props.onChange({ target: { value: name } }); });
    await act(async () => { form().props.onSubmit({ preventDefault() {} }); });
    await settle();
  };
  const dialog = () => root.findAllByProps({ role: 'alertdialog' })[0];
  const confirm = async () => {
    await act(async () => { dialog().findAllByType('button')[0].props.onClick(); });
    await settle();
  };
  return { view, menu, create, dialog, confirm };
}

test('undoing a new file puts it, with what was written in it since, in Trash, and redo brings it back', async () => {
  const explorer = await openExplorer();
  await explorer.create('New File', 'plan.md');
  files.set('plan.md', 'an hour of work');

  assert.ok(await explorer.menu('Undo File Operation'));
  assert.match(words(explorer.dialog()), /Move “plan.md” to Trash\?/);
  await explorer.confirm();
  assert.equal(files.has('plan.md'), false);
  assert.deepEqual(deleted, [], 'nothing is deleted');
  assert.ok([...files].some(([path, text]) => /^\.fire-explorer-trash\/.+\/item$/.test(path) && text === 'an hour of work'));

  assert.ok(await explorer.menu('Redo File Operation'));
  assert.equal(files.get('plan.md'), 'an hour of work');

  assert.ok(await explorer.menu('Undo File Operation'), 'and it can be undone again');
  await explorer.confirm();
  assert.equal(files.has('plan.md'), false);
  await act(async () => { explorer.view.unmount(); });
});

test('redo still makes the item when Trash no longer holds it', async () => {
  const explorer = await openExplorer();
  await explorer.create('New Folder', 'notes');
  files.set('notes/one.md', 'one');
  await explorer.menu('Undo File Operation');
  await explorer.confirm();
  assert.ok([...files].some(([path, text]) => path.endsWith('/item/one.md') && text === 'one'));
  for (const path of [...files.keys()]) if (path.startsWith('.fire-explorer-trash')) files.delete(path);

  await explorer.menu('Redo File Operation');
  assert.equal(files.get('notes'), null);
  assert.equal(files.has('notes'), true);
  await act(async () => { explorer.view.unmount(); });
});
