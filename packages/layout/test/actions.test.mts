// The layout actions an agent uses (Herdr's names): the demo, end to
// end over a fake engine: "put the panel on the right" clones fire, edits the copy's file and switches to it; undo puts
// it back. layout.read explains the vocabulary; a broken file is refused with its reason.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';

import type { FrameSnap } from '../src/store.ts';

// Loaded as the door-actions test loads its module, so the shared appearance code's CSS goes through register-css.
const require = createRequire(import.meta.url);
const { layoutActions } = require('../src/actions.ts') as typeof import('../src/actions.ts');
const { createLayoutStore, SHIPPED_FILES } = require('../src/store.ts') as typeof import('../src/store.ts');
const { findBlock } = require('../src/schema.ts') as typeof import('../src/schema.ts');

function engine() {
  const files = new Map<string, { text: string; version: string }>();
  let n = 0;
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  const where = (name: string) => `/home/me/.fire/layouts/${name}.json`;
  const fetch = async (input: string, init: RequestInit = {}) => {
    const url = new URL(input, 'http://engine');
    if (url.pathname === '/api/layouts') return json(200, { ok: true, folder: '/home/me/.fire/layouts', layouts: [...files].map(([name, f]) => ({ name, file: where(name), version: f.version, error: null })) });
    const match = url.pathname.match(/^\/api\/layouts\/([^/]+)(\/error)?$/)!;
    const name = decodeURIComponent(match[1]!);
    if (match[2]) return json(200, { ok: true });
    const method = init.method ?? 'GET';
    if (method === 'GET') {
      const file = files.get(name);
      return file ? json(200, { ok: true, name, text: file.text, version: file.version, file: where(name) }) : json(404, { ok: false });
    }
    if (method === 'PUT') {
      if (url.searchParams.get('create') === '1' && files.has(name)) return json(409, { ok: false });
      files.set(name, { text: String(init.body), version: `v${(n += 1)}` });
      return json(200, { ok: true, name, file: where(name), version: `v${n}` });
    }
    if (method === 'DELETE') {
      if (files.get(name)?.version !== url.searchParams.get('version')) return json(409, { ok: false });
      files.delete(name);
      return json(200, { ok: true, removed: true });
    }
    return json(405, {});
  };
  return { fetch, files, edit: (name: string, change: (layout: any) => void) => {
    const layout = JSON.parse(files.get(name)!.text);
    change(layout);
    files.set(name, { text: JSON.stringify(layout, null, 2), version: `v${(n += 1)}` });
  } };
}

function door() {
  const fake = engine();
  const store = createLayoutStore({ door: 'fire', home: 'fire', label: 'Fire', fetch: fake.fetch as typeof fetch, storage: null });
  // The door's undo, as door-actions keeps it: one record per change, restore puts the frame back.
  const undos: { label: string; frame: FrameSnap }[] = [];
  const actions = layoutActions({ store, label: 'Fire', view: () => ({ door: 'fire' }), remember: (label, frame) => undos.push({ label, frame }) });
  const run = async (name: string, args: Record<string, unknown> = {}) => {
    const answer = await actions.find((a) => a.name === name)!.run(args);
    return answer as { ok: boolean; code: string; message: string; result?: any };
  };
  const undo = () => {
    const last = undos.pop()!;
    store.restore(last.frame);
    return last.label;
  };
  const order = () => (findBlock(store.get().layout, 'panel')!.path.at(-1) as unknown as { children: { id: string }[] }).children.map((c) => c.id).join(' ');
  return { fake, store, run, undo, undos, order };
}

test('Herdr\'s names, plus our layout.read; no layout.arrange where the door leaves arranging off (Fire)', () => {
  const names = layoutActions({ store: createLayoutStore({ door: 'x', home: 'fire', label: 'Fire', storage: null, fetch: (async () => new Response('{}')) as typeof fetch }), label: 'Fire', view: () => null, remember: () => {} }).map((a) => a.name);
  assert.deepEqual(names, ['layout.read', 'layout.switch', 'layout.clone', 'layout.move', 'layout.reset']);
});

test('the demo: "put the panel on the right" clones fire, edits the copy, switches; undo puts it back', async () => {
  const { fake, store, run, undo, undos, order } = door();
  assert.equal(order(), 'rail panel panes');

  const read = await run('layout.read');
  assert.ok(read.ok);
  assert.equal(read.result.shown, 'fire');
  assert.deepEqual(read.result.layout, SHIPPED_FILES.fire);
  assert.deepEqual(Object.keys(read.result.blocks), ['rail', 'panel', 'panes', 'usage']);
  assert.match(read.result.guide, /layout\.clone copies one into \/home\/me\/\.fire\/layouts/);

  const cloned = await run('layout.clone', { name: 'fire', as: 'panel-right' });
  assert.ok(cloned.ok, cloned.message);
  assert.equal(cloned.result.said, '“panel-right” is a copy of fire, now on screen; it looks the same until its file changes.');
  assert.equal(cloned.result.file, '/home/me/.fire/layouts/panel-right.json');
  assert.equal(order(), 'rail panel panes', 'a copy looks the same');

  // The agent edits the file: the panel moves after the panes.
  fake.edit('panel-right', (layout) => {
    const row = layout.children[0].children;
    row.push(row.splice(row.findIndex((c: { id: string }) => c.id === 'panel'), 1)[0]);
  });
  const shown = await run('layout.switch', { name: 'panel-right' });
  assert.ok(shown.ok, shown.message);
  assert.equal(shown.result.said, 'Fire redrew “panel-right” from its file.');
  assert.equal(order(), 'rail panes panel');
  assert.deepEqual(shown.result.frame, { layout: 'panel-right', from: 'yours', problem: null, backKey: 'ctrl-alt-shift-escape', arranged: false });
  assert.equal(undos.length, 1, 'redrawing the layout already shown is not a change of its own');

  // "undo": Fire's own layout is back; the copy was edited, so it stays.
  assert.equal(undo(), 'the copy panel-right');
  assert.equal(store.get().name, 'fire');
  assert.equal(order(), 'rail panel panes');
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.ok(fake.files.has('panel-right'));

  // Switching to it again is a change undo reverses.
  const again = await run('layout.switch', { name: 'panel-right' });
  assert.equal(again.result.said, 'Fire shows the layout “panel-right” now.');
  assert.equal(again.result.undo, 'undo');
  assert.equal(undo(), 'switching to panel-right');
  assert.equal(store.get().name, 'fire');
});

test('a broken copy is refused with the reason; Fire keeps what it shows; read says why', async () => {
  const { fake, run, store } = door();
  await run('layout.clone', { name: 'fire', as: 'mine' });
  await run('layout.switch', { name: 'fire' });
  fake.edit('mine', (layout) => { layout.children[0].children[0].content = { mod: 'clippy' }; });
  const refused = await run('layout.switch', { name: 'mine' });
  assert.equal(refused.ok, false);
  assert.equal(refused.code, 'layout_broken');
  assert.match(refused.message, /Fire runs no mods and a layout is data only.*Fire still shows fire\.$/);
  assert.equal(store.get().name, 'fire');
  const read = await run('layout.read', { name: 'mine' });
  assert.match(read.result.problem, /frame › rail: “mod” can't be used here/);
  assert.equal(typeof read.result.layout, 'string', 'a file that does not check is shown as its text');
  const exists = await run('layout.clone', { name: 'fire', as: 'mine' });
  assert.equal(exists.code, 'layout_exists');
  const bad = await run('layout.clone', { name: 'fire', as: 'Not A Name' });
  assert.equal(bad.code, 'invalid_arguments');
  const unknown = await run('layout.switch', { name: 'none' });
  assert.equal(unknown.code, 'layout_unavailable');
  const extra = await run('layout.switch', { name: 'fire', confirmed: true });
  assert.equal(extra.code, 'invalid_arguments', 'unknown arguments are errors (Herdr: they never fall back)');
});
