// A made theme's kept CSS is only what draws until the engine answers. The shared settings can put an older page's copy
// back (compiled before --text-selection existed) and boot the window again (fire-boot.ts); that boot compiles the
// engine's list again, so the selection is seen and the fresh copy is kept (and goes up to every device).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { registerHooks } from 'node:module';
import { fakeViewFeed } from './view-feed.fixture';

// made-themes-page.ts brings the material layer's stylesheet; a test has no use for it.
registerHooks({ load: (url, context, next) => (url.endsWith('.css') ? { format: 'module', source: '', shortCircuit: true } : next(url, context)) });

const KEPT = 'fire:made-themes:v1';
const THEME = 'theme';
const manifestOf = () => ({ themeCatalog: [{ id: 'pitch' }], appearanceProjection: {
  defaultThemeId: 'pitch', defaultMode: 'dark', modes: [{ id: 'dark' }], themeSettingsKey: THEME, modeSettingsKey: 'mode' } });
const theme = JSON.parse(readFileSync(new URL('../../../engine/fire_engine/themes/blood-guild.json', import.meta.url), 'utf8'));
const until = async (done: () => boolean) => { for (let n = 0; n < 500 && !done(); n += 1) await wait(10); assert.ok(done(), 'it never came'); };
const wait = (ms = 20) => new Promise((resolve) => setTimeout(resolve, ms));

/** Just enough of a page for made-themes-page.ts: storage, <head>, a style by id, the catalog's events. */
function page() {
  const store = new Map<string, string>();
  const attributes = new Map<string, string>();
  const byId = new Map<string, { id: string; textContent: string }>();
  const element = (tag: string) => {
    const el = { tag, id: '', className: '', textContent: '', children: [] as unknown[],
      setAttribute() {}, appendChild(child: { id?: string }) { this.children.push(child); if (child.id) byId.set(child.id, child as never); } };
    return el;
  };
  const head = element('head');
  const scope: Record<string, unknown> = {
    localStorage: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => { store.set(key, String(value)); },
      removeItem: (key: string) => { store.delete(key); },
    },
    dispatchEvent: () => true, addEventListener() {}, removeEventListener() {},
  };
  const document = {
    head, body: element('body'),
    documentElement: { getAttribute: (name: string) => attributes.get(name) ?? null, setAttribute: (name: string, value: string) => { attributes.set(name, value); } },
    createElement: element,
    getElementById: (id: string) => byId.get(id) ?? null,
    querySelector: () => null,
  };
  return { scope, document, store, style: () => byId.get('me-made-themes')?.textContent ?? '' };
}

test('a boot on an older kept copy compiles the made themes again, also the second boot of one page', async () => {
  const { scope, document, store, style } = page();
  const feed = fakeViewFeed(scope);
  const saved = { window: globalThis.window, document: globalThis.document, StorageEvent: globalThis.StorageEvent };
  Object.assign(globalThis, { window: scope, document, StorageEvent: class { constructor(public type: string) {} } });
  try {
    const { compileMadeTheme } = await import('../../tokens/src/made-themes.ts');
    const { bootMadeThemes } = await import('../src/made-themes-page.ts');
    const fresh = compileMadeTheme(theme);
    const old = JSON.stringify([{ entry: fresh.entry, css: fresh.css.replace(/\s*--text-selection(-rgb)?:[^;]*;/g, '') }]);
    assert.ok(fresh.css.includes('--text-selection') && !old.includes('--text-selection'));
    const fetcher = async () => new Response(JSON.stringify({ ok: true, version: 'one', themes: [theme, { ...theme, id: 'came-along', name: 'Came along' }], shipped: ['came-along'] }));
    const manifest = manifestOf();

    store.set(THEME, theme.id);
    store.set(KEPT, old);
    bootMadeThemes(manifest, fetcher);
    assert.ok(!style().includes('--text-selection'), 'the kept copy draws first');
    const listed = manifest.themeCatalog as { id: string; shipped?: boolean }[];
    await until(() => listed.some((entry) => entry.id === 'came-along'));
    assert.ok(style().includes('--text-selection'), 'the engine\'s list, compiled by this page, replaces it');
    assert.ok(store.get(KEPT)!.includes('--text-selection'), 'and is kept');

    assert.deepEqual(listed.filter((entry) => entry.shipped).map((entry) => entry.id), ['came-along'], 'the app’s own made themes are told from the person’s');

    // The shared settings answer late with another device's older copy, and the window boots again.
    store.set(KEPT, old);
    bootMadeThemes(manifest, fetcher);
    await until(() => style().includes('--text-selection') && store.get(KEPT)!.includes('--text-selection'));
    assert.ok(style().includes('--text-selection'), 'the second boot compiles again, though the engine\'s list is the same');
    assert.ok(store.get(KEPT)!.includes('--text-selection'), 'and keeps the fresh copy');
  } finally {
    feed.disconnect();
    Object.assign(globalThis, saved);
  }
});

test('only the chosen theme is kept, and a choice this page has no copy of stands until the engine\'s list says', async () => {
  const { scope, document, store } = page();
  const feed = fakeViewFeed(scope);
  const saved = { window: globalThis.window, document: globalThis.document, StorageEvent: globalThis.StorageEvent };
  Object.assign(globalThis, { window: scope, document, StorageEvent: class { constructor(public type: string) {} } });
  const kept = () => (JSON.parse(store.get(KEPT) ?? '[]') as { entry: { id: string } }[]).map((k) => k.entry.id);
  try {
    const { applyAppearance } = await import('@/lib/appearance/useAppearanceMode');
    const { bootMadeThemes, madeThemes, refreshMadeThemes } = await import('../src/made-themes-page.ts');
    let themes = Array.from({ length: 100 }, (_, n) => ({ id: `made-${n}`, name: `Made ${n}`, base: 'pitch', modes: {} }));
    const fetcher = async () => new Response(JSON.stringify({ ok: true, version: String(themes.length), themes }));
    const manifest = manifestOf();

    // The theme on screen, its copy not kept (the settings refused the whole list, or never had it).
    store.set(THEME, 'made-99');
    document.documentElement.setAttribute('data-constellation-theme', 'made-99');
    bootMadeThemes(manifest, fetcher);
    assert.equal(store.get(THEME), 'made-99', 'the choice stands while the engine\'s list is on its way');
    await until(() => madeThemes().length === 100);
    assert.equal(store.get(THEME), 'made-99');
    assert.equal(madeThemes().length, 100);
    assert.deepEqual(kept(), ['made-99']);

    applyAppearance(manifest as never, { themeId: 'made-3' });
    await wait(0);
    assert.deepEqual(kept(), ['made-3'], 'another choice, another copy');

    bootMadeThemes(manifest, fetcher);
    assert.equal(madeThemes().length, 100, 'a second boot on the one copy keeps the menu');
    await wait(100);
    assert.deepEqual(kept(), ['made-3']);

    themes = themes.filter((t) => t.id !== 'made-3');
    await refreshMadeThemes(fetcher);
    assert.equal(store.get(THEME), 'pitch', 'its file gone, the default takes its place');
    assert.deepEqual(kept(), []);
  } finally {
    feed.disconnect();
    Object.assign(globalThis, saved);
  }
});

test('the chosen theme is drawn first, the others come one at a time, and a choice, a save or a removal in between holds', async () => {
  const { scope, document, store, style } = page();
  const feed = fakeViewFeed(scope);
  const saved = { window: globalThis.window, document: globalThis.document, StorageEvent: globalThis.StorageEvent };
  Object.assign(globalThis, { window: scope, document, StorageEvent: class { constructor(public type: string) {} } });
  const ids = () => JSON.parse(store.get(KEPT) ?? '[]').map((k: { entry: { id: string } }) => k.entry.id);
  try {
    const { applyAppearance } = await import('@/lib/appearance/useAppearanceMode');
    const { bootMadeThemes, madeThemes, removeMadeTheme, saveMadeTheme } = await import('../src/made-themes-page.ts');
    let themes = Array.from({ length: 60 }, (_, n) => ({ id: `turn-${n}`, name: `Turn ${n}`, base: 'pitch', modes: {} }));
    let version = 0;
    const fetcher = async (url: string, init?: RequestInit) => {
      const id = url.split('/')[3];
      if (init?.method) {
        themes = themes.filter((t) => t.id !== id);
        if (init.method === 'PUT') themes.push(JSON.parse(String(init.body)));
        version += 1;
      }
      return new Response(JSON.stringify({ ok: true, version: `turns-${version}`, themes }));
    };
    const manifest = manifestOf();
    const listed = (id: string) => madeThemes().some((t) => t.id === id);
    const all = () => themes.every((t) => listed(t.id)) && !listed('turn-5');

    store.set(THEME, 'turn-59');
    document.documentElement.setAttribute('data-constellation-theme', 'turn-59');
    bootMadeThemes(manifest, fetcher);
    await until(() => listed('turn-59'));
    assert.ok(style().includes('turn-59') && !listed('turn-0'), 'the last file, chosen, is drawn before the first');
    assert.deepEqual(ids(), ['turn-59']);

    // All of it while the others are on their way.
    await saveMadeTheme({ id: 'fresh', name: 'Fresh', base: 'pitch', modes: {} }, fetcher);
    assert.ok(listed('fresh') && !listed('turn-0'), 'saved, and the rest is still coming');
    applyAppearance(manifest as never, { themeId: 'fresh' });
    await wait(0);
    assert.deepEqual(ids(), ['fresh']);
    await removeMadeTheme('turn-5', fetcher);
    assert.ok(!listed('turn-0'), 'removed, and the rest is still coming');
    assert.equal(store.get(THEME), 'fresh');

    // A choice whose own turn hasn't come (another device made it) stands too.
    store.set(THEME, 'turn-40');
    document.documentElement.setAttribute('data-constellation-theme', 'turn-40');
    await until(all);
    assert.equal(store.get(THEME), 'turn-40');
    assert.deepEqual(ids(), ['turn-40']);
    assert.deepEqual(madeThemes().map((t) => t.id), themes.map((t) => t.id), 'every theme once, in the engine\'s order');
  } finally {
    feed.disconnect();
    Object.assign(globalThis, saved);
  }
});
