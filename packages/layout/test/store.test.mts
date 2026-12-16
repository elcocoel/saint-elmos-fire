// Which layout a door shows, kept safe: shipped layouts are bundled and never change; a
// personal one is a file the engine keeps, read again while shown; a broken file never draws (the last good stays and
// the reason is said, written beside the file); the fixed key always brings the door's own back; undo puts it back.
import assert from 'node:assert/strict';
import test from 'node:test';

import { createLayoutStore, shippedVersion, SHIPPED_FILES } from '../src/store.ts';
import { findBlock } from '../src/schema.ts';

type FileEntry = { text: string; version: string };

/** A fake engine: /api/layouts as layout_routes.py answers it. */
function engine() {
  const files = new Map<string, FileEntry>();
  const errors = new Map<string, string>();
  let n = 0;
  const version = () => `v${(n += 1)}`;
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  const fetch = async (input: string, init: RequestInit = {}) => {
    const url = new URL(input, 'http://engine');
    const method = init.method ?? 'GET';
    if (url.pathname === '/api/layouts') {
      return json(200, { ok: true, folder: '/home/me/.fire/layouts', layouts: [...files].map(([name, f]) => ({ name, file: `/home/me/.fire/layouts/${name}.json`, version: f.version, error: errors.get(name) ?? null })) });
    }
    const match = url.pathname.match(/^\/api\/layouts\/([^/]+)(\/error)?$/);
    if (!match) return json(404, { ok: false });
    const name = decodeURIComponent(match[1]!);
    if (match[2]) {
      const { reason } = JSON.parse(String(init.body)) as { reason: string | null };
      if (reason === null) errors.delete(name); else errors.set(name, reason);
      return json(200, { ok: true });
    }
    if (method === 'GET') {
      const file = files.get(name);
      return file ? json(200, { ok: true, name, text: file.text, version: file.version, file: `/home/me/.fire/layouts/${name}.json` }) : json(404, { ok: false, error: 'none' });
    }
    if (method === 'PUT') {
      if (url.searchParams.get('create') === '1' && files.has(name)) return json(409, { ok: false, exists: true });
      const entry = { text: String(init.body), version: version() };
      files.set(name, entry);
      return json(200, { ok: true, name, file: `/home/me/.fire/layouts/${name}.json`, version: entry.version });
    }
    if (method === 'DELETE') {
      const wanted = url.searchParams.get('version');
      if (wanted && files.get(name)?.version !== wanted) return json(409, { ok: false });
      files.delete(name);
      return json(200, { ok: true, removed: true });
    }
    return json(405, { ok: false });
  };
  /** Someone edits a file by hand (or an agent writes it). */
  const write = (name: string, value: unknown) => files.set(name, { text: typeof value === 'string' ? value : JSON.stringify(value, null, 2), version: version() });
  return { fetch, files, errors, write };
}

function memory() {
  const kept = new Map<string, string>();
  return { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => { kept.set(k, v); }, kept };
}

const fire = SHIPPED_FILES.fire as { children: [{ children: unknown[] }, unknown] };
/** fire.json with the panel after the panes. */
function panelRight(from: Record<string, unknown>) {
  const copy = JSON.parse(JSON.stringify(from)) as { children: [{ children: { id: string }[] }, unknown] };
  const row = copy.children[0].children;
  const panel = row.splice(row.findIndex((c) => c.id === 'panel'), 1)[0]!;
  row.push(panel);
  return copy;
}
const order = (store: ReturnType<typeof createLayoutStore>) => {
  const frame = findBlock(store.get().layout, 'panes')!.path.at(-1) as unknown as { children: { id: string }[] };
  return frame.children.map((c) => c.id).join(' ');
};

function setup(storage = memory()) {
  const fake = engine();
  const store = createLayoutStore({ door: 'fire', home: 'fire', label: 'Fire', fetch: fake.fetch as typeof fetch, storage });
  const notices: string[] = [];
  store.onNotice((text) => notices.push(text));
  return { fake, store, notices, storage };
}

test('Fire starts on its own, shipped layout, with no request', () => {
  const { store } = setup();
  assert.equal(store.get().name, 'fire');
  assert.equal(store.get().source, 'shipped');
  assert.equal(order(store), 'rail panel panes');
});

test('clone copies fire into a file of the user\'s own, records where it came from, and shows it; a name in use is refused', async () => {
  const { fake, store } = setup();
  const made = await store.clone('fire', 'panel-right');
  assert.ok(made.ok);
  assert.equal(made.file, '/home/me/.fire/layouts/panel-right.json');
  const written = JSON.parse(fake.files.get('panel-right')!.text);
  assert.deepEqual(Object.keys(written).slice(0, 4), ['id', 'type', 'title', 'cloned_from']);
  assert.deepEqual(written.cloned_from, { name: 'fire', version: shippedVersion('fire') });
  assert.equal(store.get().name, 'panel-right');
  assert.equal(store.get().source, 'personal');
  const again = await store.clone('fire', 'panel-right');
  assert.equal(again.ok, false);
  assert.equal(!again.ok && again.code, 'layout_exists');
  const shipped = await store.clone('panel-right', 'fire');
  assert.equal(!shipped.ok && shipped.code, 'layout_shipped');
  const copy = await store.clone('fire');
  assert.ok(copy.ok && copy.name === 'fire-copy');
});

test('an edit to the shown file draws on the next read; switching to it reads it now', async () => {
  const { fake, store } = setup();
  await store.clone('fire', 'panel-right');
  fake.write('panel-right', panelRight(JSON.parse(fake.files.get('panel-right')!.text)));
  await store.refresh();
  assert.equal(order(store), 'rail panes panel');
  // An unchanged file is not drawn again.
  const before = store.get();
  await store.refresh();
  assert.equal(store.get(), before);
  const again = await store.switchTo('panel-right');
  assert.ok(again.ok && !again.changed);
});

test('a broken file never draws: the last good stays, the reason is said once and written beside the file, then cleared', async () => {
  const { fake, store, notices } = setup();
  await store.clone('fire', 'panel-right');
  fake.write('panel-right', panelRight(JSON.parse(fake.files.get('panel-right')!.text)));
  await store.refresh();
  const good = store.get().layout;
  const broken = panelRight(fire) as unknown as { children: [{ children: { content: { block: string } }[] }] };
  broken.children[0].children[0]!.content.block = 'clock';
  fake.write('panel-right', broken);
  await store.refresh();
  await store.refresh();
  assert.equal(store.get().layout, good, 'the last good layout stays on screen');
  assert.equal(store.get().error, 'frame › rail: Fire has no block called “clock”. Its blocks are rail, panel, panes and usage.');
  assert.deepEqual(notices, ['Your layout “panel-right” has a problem, so Fire kept the last good one: frame › rail: Fire has no block called “clock”. Its blocks are rail, panel, panes and usage.']);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(fake.errors.get('panel-right'), store.get().error);
  // Not JSON at all: the same.
  fake.write('panel-right', '{ "id": "root", ');
  await store.refresh();
  assert.match(store.get().error!, /^It isn't valid JSON/);
  // Fixed: it draws, and the error file goes.
  fake.write('panel-right', panelRight(fire));
  await store.refresh();
  assert.equal(store.get().error, null);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(fake.errors.has('panel-right'), false);
});

test('switching to a broken file is refused with the reason, and nothing on screen changes', async () => {
  const { fake, store } = setup();
  fake.write('mine', { id: 'root', type: 'row', gap: 6, children: [{ id: 'p', type: 'block', content: { block: 'panes' } }] });
  const answer = await store.switchTo('mine');
  assert.equal(answer.ok, false);
  assert.equal(!answer.ok && answer.code, 'layout_broken');
  assert.match(!answer.ok ? answer.reason : '', /“gap” is Herdr's, and Fire doesn't take it yet/);
  assert.equal(store.get().name, 'fire');
  const none = await store.switchTo('nothing-here');
  assert.equal(!none.ok && none.code, 'layout_unavailable');
});

test('a shown file that is deleted brings Fire\'s own back, and says so', async () => {
  const { fake, store, notices } = setup();
  await store.clone('fire', 'mine');
  fake.files.delete('mine');
  await store.refresh();
  assert.equal(store.get().name, 'fire');
  assert.deepEqual(notices, ['Your layout “mine” is gone, so Fire shows its own again.']);
});

test('the fixed key always brings Fire\'s own back; the file is kept (its chord: test/window-keys.test.mts)', async () => {
  const { fake, store, notices } = setup();
  await store.clone('fire', 'panel-right');
  assert.equal(store.backHome(), true);
  assert.equal(store.get().name, 'fire');
  assert.ok(fake.files.has('panel-right'));
  assert.deepEqual(notices, ['Fire\'s own layout is back. Yours is kept: “panel-right”.']);
  assert.equal(store.backHome(), false, 'already home: nothing to do');
});

test('undo\'s restore: the layout before comes back at once, and a copy goes only while unchanged', async () => {
  const { fake, store } = setup();
  const before = store.snapshot();
  const made = await store.clone('fire', 'panel-right');
  assert.ok(made.ok);
  store.restore({ ...before, made: [{ name: 'panel-right', version: made.version }] });
  assert.equal(store.get().name, 'fire');
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(fake.files.has('panel-right'), false, 'an untouched copy goes');
  // An edited copy stays.
  const again = await store.clone('fire', 'panel-right');
  assert.ok(again.ok);
  fake.write('panel-right', panelRight(fire));
  store.restore({ shown: 'fire', made: [{ name: 'panel-right', version: again.version }] });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(fake.files.has('panel-right'), true, 'an edited copy stays');
  // Back to a personal layout this page has drawn: at once, from memory.
  await store.switchTo('panel-right');
  const mark = store.snapshot();
  await store.switchTo('fire');
  store.restore(mark);
  assert.equal(store.get().name, 'panel-right');
  assert.equal(order(store), 'rail panes panel');
});

test('a reload draws the kept personal layout at once, before the engine answers', async () => {
  const storage = memory();
  const first = setup(storage);
  await first.store.clone('fire', 'panel-right');
  first.fake.write('panel-right', panelRight(fire));
  await first.store.refresh();
  const reloaded = createLayoutStore({ door: 'fire', home: 'fire', label: 'Fire', fetch: (async () => { throw new Error('engine away'); }) as typeof fetch, storage });
  assert.equal(reloaded.get().name, 'panel-right');
  assert.equal(order(reloaded), 'rail panes panel');
  // A kept copy that no longer checks (a newer schema refused it) is not drawn: Fire's own instead.
  storage.setItem('fire:layout:fire', JSON.stringify({ name: 'odd', layout: { id: 'root', type: 'row', children: [{ id: 'x', type: 'block', content: { mod: 'x' } }] } }));
  assert.equal(createLayoutStore({ door: 'fire', home: 'fire', label: 'Fire', fetch: first.fake.fetch as typeof fetch, storage }).get().name, 'fire');
});
