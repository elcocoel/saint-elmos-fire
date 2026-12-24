// The rail: the panel button first; below it one icon per connected
// home with the app's own logo, Orca when it's on this Mac (it works like any other app); the
// picked one marked, a click picks its tree and opens a folded panel;
// Now and Projects gone; a "+" below the homes opens the setup card: the message from /connect/ with Copy, then live
// progress from /api/homes; the new home's logo appears in the rail once it connects. No list of apps anywhere.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';

import { register } from 'node:module';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { fakeViewFeed } from '../../ui/test/view-feed.fixture';
import type { HomeSection } from '@elmo/orca-client/homes';
import type { HomeSectionViewProps, HomeSectionViews } from '../src/HomeSections.tsx';

register(
  'data:text/javascript,' +
    encodeURIComponent(
      "export async function load(url, context, next) { return url.endsWith('.css') ? { format: 'module', source: 'export default {};', shortCircuit: true } : next(url, context); }",
    ),
);

const store = new Map<string, string>();
const scope = globalThis as Record<string, unknown>;
scope.localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); }, removeItem: (k: string) => { store.delete(k); } };
scope.window = globalThis;
const viewFeed = fakeViewFeed(scope);
scope.matchMedia = (query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });
scope.requestAnimationFrame ??= (fn: () => void) => setTimeout(fn, 0);
scope.addEventListener ??= () => {};
scope.removeEventListener ??= () => {};
scope.getComputedStyle = () => ({ getPropertyValue: () => '', fontSize: '16px' });
scope.document = { documentElement: {}, getElementById: () => null, visibilityState: 'visible', addEventListener() {}, removeEventListener() {} };

const ORCA = { id: 'orca', name: 'Orca', agent: 'orca', state: 'connected', reason: '', builtIn: true };
const MESSAGE = 'Connect yourself to Fire.\n\nRead `~/.fire/connect/GUIDE.md` and follow it step by step.';
let answer: Record<string, unknown> = { homes: [ORCA] };
const posted: string[] = [];
scope.fetch = async (url: string, init?: { method?: string }) => {
  if (init?.method === 'POST' && url.endsWith('/disconnect')) {
    posted.push(url);
    const id = /^\/api\/homes\/([^/]+)\/disconnect$/.exec(url)?.[1];
    const homes = (answer.homes as { id: string; name: string; builtIn?: boolean }[]) ?? [];
    const gone = homes.find((h) => h.id === id);
    // An app's entry goes; Orca, built in, stays on this Mac as 'available' (the engine's switch, fire_engine/orca_home.py).
    if (gone) answer = { ...answer, homes: gone.builtIn ? homes.map((h) => (h.id === id ? { ...h, state: 'available' } : h)) : homes.filter((h) => h.id !== id) };
    if (gone) viewFeed.emit('homes');
    return { ok: !!gone, status: gone ? 200 : 404, json: async () => (gone ? { ok: true, id, name: gone.name } : { error: 'not found' }) };
  }
  if (init?.method === 'POST' && url.endsWith('/connect')) {
    posted.push(url);
    const id = /^\/api\/homes\/([^/]+)\/connect$/.exec(url)?.[1];
    const homes = (answer.homes as { id: string; name: string; state: string }[]) ?? [];
    const back = homes.find((h) => h.id === id && h.state === 'available');
    if (back) answer = { ...answer, homes: homes.map((h) => (h.id === id ? { ...h, state: 'connected' } : h)) };
    if (back) viewFeed.emit('homes');
    return { ok: !!back, status: back ? 200 : 400, json: async () => (back ? { ok: true, id, name: back.name } : { error: 'no' }) };
  }
  if (url === '/api/homes/myapp/setup' && setupAnswer) return { ok: true, status: 200, json: async () => setupAnswer };
  // The models meter polls /api/models; an unknown route is a 404, so it shows "unavailable" instead of throwing on {}.
  if (url.startsWith('/api/models')) return { ok: false, status: 404, json: async () => ({}) };
  return { ok: true, status: url === '/api/homes' ? 200 : 404, json: async () => (url === '/api/homes' ? answer : {}) };
};
let setupAnswer: Record<string, unknown> | null = null;
let copied: string | null = null;
Object.defineProperty(globalThis, 'navigator', { value: { clipboard: { writeText: async (text: string) => { copied = text; } } }, configurable: true });

const { CompanionShell } = await import('../src/CompanionShell.tsx');
const { surfaceActions } = await import('@elmo/surface/actions');
const { pickedHome, pickHome } = await import('@elmo/orca-client/homes');

type R = TestRenderer.ReactTestRenderer;
const textOf = (node: TestRenderer.ReactTestInstance): string =>
  node.children.map((c) => (typeof c === 'string' ? c : textOf(c))).join('');
const railButtons = (r: R) => r.root.findByProps({ className: 'fm-rail' }).findAll((n) => n.type === 'button');
const homeButton = (r: R, id: string) => r.root.findAll((n) => n.type === 'button' && n.props['data-home'] === id)[0];
const addButton = (r: R) => r.root.findAll((n) => n.type === 'button' && n.props['aria-label'] === 'Connect an agent')[0];

async function settle() {
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
}

async function mount(onSettings?: () => void): Promise<R> {
  let renderer!: R;
  act(() => {
    renderer = TestRenderer.create(
      <CompanionShell tree={null} treeError={null} selectedId={null} onSelect={() => {}} onSettings={onSettings}>
        <div />
      </CompanionShell>,
      { createNodeMock: () => ({ style: { setProperty() {}, removeProperty() {} }, getBoundingClientRect: () => ({ width: 1440 }), addEventListener() {}, removeEventListener() {}, contains: () => false }) },
    );
  });
  await settle();
  return renderer;
}

test('Fire Settings stays on the rail independently of connected apps', async () => {
  const cases = [[], [ORCA], [{ id: 'myapp', name: 'My App', agent: 'codex', state: 'connected' }]];
  for (const homes of cases) {
    answer = { homes };
    let opened = 0;
    const renderer = await mount(() => { opened++; });
    try {
      const settings = railButtons(renderer).filter(button => button.props['aria-label'] === 'Settings');
      assert.equal(settings.length, 1, 'Settings must not depend on an app, its sections or phone pairing placement');
      act(() => settings[0].props.onClick());
      assert.equal(opened, 1);
    } finally { act(() => renderer.unmount()); }
  }
});

test('every section in each shipped connector rail renders a distinct glyph', async () => {
  const { renderToStaticMarkup } = await import('react-dom/server');
  const { HomeSectionButton } = await import('../src/HomeSections.tsx');
  const connections = new URL('../../../engine/connections/', import.meta.url);
  for (const { name } of readdirSync(connections, { withFileTypes: true }).filter(entry => entry.isDirectory())) {
    const files = readdirSync(new URL(name + '/', connections));
    if (!files.includes('sections.json')) continue;
    const sections: HomeSection[] = JSON.parse(readFileSync(new URL(name + '/sections.json', connections), 'utf8'));
    const seen = new Map<string, string>();
    for (const section of sections) {
      const button = renderToStaticMarkup(<HomeSectionButton section={section} active={false} onSelect={() => {}} />);
      const svg = button.match(/<svg\b[\s\S]+?<\/svg>/)?.[0];
      assert.ok(svg, name + '/' + section.id);
      assert.ok(!seen.has(svg), name + ': ' + section.id + ' repeats ' + seen.get(svg));
      seen.set(svg, section.id);
    }
  }
});

test('the panel button comes first, then Orca when it is on this Mac; Now and Projects are gone', async () => {
  store.clear();
  pickHome('orca');
  answer = { homes: [ORCA] };
  const r = await mount();
  try {
  const buttons = railButtons(r);
  assert.match(String(buttons[0].props['aria-label']), /panel/, 'the collapse button is first');
  assert.equal(buttons[1].props['data-home'], 'orca', 'Orca comes right below it, even alone');
  assert.equal(homeButton(r, 'orca').props['aria-pressed'], true, 'the picked home is marked');
  for (const gone of ['Now', 'Projects']) {
    assert.equal(r.root.findAll((n) => n.type === 'button' && n.props['aria-label'] === gone).length, 0, `${gone} is gone`);
  }
  assert.equal(addButton(r), undefined, 'no + while the engine has homes off (no setup message)');
  } finally {
    act(() => r.unmount());
  }
});

test("a connected home's logo appears; a click picks its tree and opens a folded panel", async () => {
  store.clear();
  store.set('fire.panel-open', 'closed');
  pickHome('orca');
  answer = { homes: [ORCA, { id: 'myapp', name: 'My App', agent: 'codex', state: 'connected', reason: '' }], setup: { message: MESSAGE } };
  const r = await mount();
  try {
  const panel = railButtons(r)[0];
  assert.equal(panel.props['aria-label'], 'Show panel', 'folded');
  const mine = homeButton(r, 'myapp');
  assert.ok(mine, "the home's icon is in the rail");
  assert.equal(String(mine.props['aria-label']), "My App's chats");
  act(() => (mine.props.onClick as () => void)());
  assert.equal(pickedHome(), 'myapp');
  assert.equal(homeButton(r, 'myapp').props['aria-pressed'], true);
  assert.equal(homeButton(r, 'orca').props['aria-pressed'], false);
  assert.equal(railButtons(r)[0].props['aria-label'], 'Hide panel', 'the click opened the panel');
  } finally {
    act(() => r.unmount());
  }
});

test('an app on its way: its logo is in the rail at once, with a ring; its card says where it stands', async () => {
  store.clear();
  pickHome('orca');
  answer = { homes: [ORCA], setup: { message: MESSAGE } };
  const r = await mount();
  try {
    // The agent registers its entry: its logo is in the rail at once, with a ring.
    answer = { homes: [ORCA, { id: 'myapp', name: 'My App', agent: 'codex', state: 'waiting', reason: 'My App’s connection isn’t finished. Ask the agent that made it to finish it.' }], setup: { message: MESSAGE } };
    await act(async () => { viewFeed.emit('homes'); });
    const mine = homeButton(r, 'myapp');
    assert.ok(mine, 'in the rail while it connects');
    assert.equal(mine.props['data-progress'], 'busy', 'with a loading ring');
    assert.equal(String(mine.props['aria-label']), 'My App: waiting');
    act(() => (mine.props.onClick as () => void)());
    assert.equal(pickedHome(), 'orca', 'a click on an app on its way opens its card, not its tree');
    const progress = () => textOf(r.root.findByProps({ className: 'fm-menu fm-home-progress' }));
    assert.match(progress(), /My App/);
    assert.match(progress(), /Waiting to connect/);
    assert.match(progress(), /connection isn’t finished/);

    // Its bridge stops at start: the ring says stuck, and the card says why.
    answer = { homes: [ORCA, { id: 'myapp', name: 'My App', agent: 'codex', state: 'unreachable', reason: 'My App didn’t start. Click its icon on the rail to try again.' }], setup: { message: MESSAGE } };
    await act(async () => { viewFeed.emit('homes'); });
    assert.equal(homeButton(r, 'myapp').props['data-progress'], 'stuck');
    assert.match(progress(), /Not answering/);
    assert.match(progress(), /My App didn’t start/);

    // A connection that comes with Fire says what to do, with the button that does it.
    answer = { homes: [ORCA, { id: 'myapp', name: 'My App', agent: 'codex', state: 'unreachable', reason: 'My App didn’t start. Try again.', action: 'retry' }], setup: { message: MESSAGE } };
    await act(async () => { viewFeed.emit('homes'); });
    assert.match(progress(), /My App didn’t start\. Try again\.Try again$/);

    // Connected: no ring, and a click picks its tree.
    answer = { homes: [ORCA, { id: 'myapp', name: 'My App', agent: 'codex', state: 'connected', reason: '' }], setup: { message: MESSAGE } };
    await act(async () => { viewFeed.emit('homes'); });
    assert.equal(homeButton(r, 'myapp').props['data-progress'], undefined);
    act(() => (homeButton(r, 'myapp').props.onClick as () => void)());
    assert.equal(pickedHome(), 'myapp');
    for (const name of ['Codex', 'Claude', 'OpenCode', 'Hermes']) {
      assert.ok(!JSON.stringify(r.toJSON()).includes(`>${name}<`), `no list of apps (${name})`);
    }
  } finally {
    act(() => r.unmount());
  }
});

test('a click on an app that is connecting sends it first, and its chats show when it has connected', async () => {
  const before = scope.fetch as (url: string, init?: { method?: string; body?: string }) => Promise<unknown>;
  const front: unknown[] = [];
  scope.fetch = async (url: string, init?: { method?: string; body?: string }) => {
    if (url !== '/api/homes/front') return before(url, init);
    front.push(JSON.parse(init!.body!));
    return { ok: true, status: 200, json: async () => ({ ok: true }) };
  };
  const row = (state: string) => ({ homes: [ORCA, { id: 'myapp', name: 'My App', agent: 'codex', state, reason: '' }], setup: { message: MESSAGE } });
  const arrives = async (dismissed: boolean) => {
    store.clear();
    pickHome('orca');
    front.length = 0;
    answer = row('starting');
    const r = await mount();
    try {
      const click = () => act(() => (homeButton(r, 'myapp').props.onClick as () => void)());
      click();
      assert.deepEqual(front.map((body) => [(body as { apps: string[] }).apps[0], (body as { clicked: boolean }).clicked]), [['myapp', true]]);
      assert.equal(pickedHome(), 'orca', 'nothing moves while it connects');
      if (dismissed) click(); // its card closed again
      answer = row('connected');
      await act(async () => { viewFeed.emit('homes'); });
      return pickedHome();
    } finally { act(() => r.unmount()); }
  };
  try {
    assert.equal(await arrives(false), 'myapp');
    assert.equal(await arrives(true), 'orca', 'the card dismissed: the window stays as it is');
  } finally { scope.fetch = before; }
});

test("disconnect: right-click an app's logo, confirm, and its entry goes; Orca has the same menu", async () => {
  store.clear();
  pickHome('orca');
  posted.length = 0;
  answer = { homes: [ORCA, { id: 'myapp', name: 'My App', agent: 'codex', state: 'connected', reason: '' }], setup: { message: MESSAGE } };
  const r = await mount();
  try {
    const menu = () => r.root.findByProps({ className: 'fm-menu fm-home-menu fm-has-corner-close' });
    act(() => (homeButton(r, 'orca').props.onContextMenu as (e: unknown) => void)({ preventDefault() {}, currentTarget: { offsetTop: 40 } }));
    act(() => (menu().findAll((n) => n.type === 'button' && textOf(n) === 'Disconnect Orca')[0].props.onClick as () => void)());
    assert.match(textOf(menu()), /Disconnect Orca\?/);
    act(() => (menu().findAll((n) => n.type === 'button' && n.props['aria-label'] === 'Close')[0].props.onClick as () => void)()); // its × is the way back
    act(() => (homeButton(r, 'myapp').props.onContextMenu as (e: unknown) => void)({ preventDefault() {}, currentTarget: { offsetTop: 96 } }));
    assert.equal(menu().props['data-tone'], 'warning', 'a warning-coloured popup');
    assert.equal(menu().props.style?.top, 96, "anchored next to the app's icon, not at the top");
    const item = menu().findAll((n) => n.type === 'button' && textOf(n) === 'Disconnect My App')[0];
    assert.ok(item, 'the menu offers to disconnect it');
    act(() => (item.props.onClick as () => void)());
    assert.match(textOf(menu()), /Disconnect My App\?/);
    assert.deepEqual(posted, [], 'nothing happens before the confirm');
    const confirm = menu().findAll((n) => n.type === 'button' && textOf(n) === 'Disconnect')[0];
    await act(async () => { await (confirm.props.onClick as () => Promise<void>)(); });
    assert.deepEqual(posted, ['/api/homes/myapp/disconnect']);
    await act(async () => { viewFeed.emit('homes'); });
    assert.equal(homeButton(r, 'myapp'), undefined, 'it left the rail');
  } finally {
    act(() => r.unmount());
  }
});

test('by voice: an agent lists the apps, disconnects one by name, Orca too, and connects Orca again', async () => {
  store.clear();
  pickHome('orca');
  posted.length = 0;
  answer = { homes: [ORCA, { id: 'myapp', name: 'My App', agent: 'codex', state: 'connected', reason: '' }], setup: { message: MESSAGE } };
  const r = await mount();
  try {
    const listed = await surfaceActions.execute({ operation: 'invoke', action: 'apps.list', arguments: {} });
    assert.ok(listed.ok);
    assert.deepEqual((listed.result as { apps: { name: string; state: string }[] }).apps.map((a) => `${a.name}:${a.state}`), ['Orca:connected', 'My App:connected']);
    const gone = await surfaceActions.execute({ operation: 'invoke', action: 'apps.disconnect', arguments: { app: 'my app' } });
    assert.ok(gone.ok, gone.message);
    assert.match(String((gone.result as { said: string }).said), /Disconnected My App/);
    assert.deepEqual(posted, ['/api/homes/myapp/disconnect']);
    const nobody = await surfaceActions.execute({ operation: 'invoke', action: 'apps.disconnect', arguments: { app: 'Nope' } });
    assert.equal(nobody.code, 'not_found');
    const orca = await surfaceActions.execute({ operation: 'invoke', action: 'apps.disconnect', arguments: { app: 'Orca' } });
    assert.ok(orca.ok, orca.message);
    assert.match(String((orca.result as { said: string }).said), /Disconnected Orca: its chats left Fire\. It connects again from the \+ on the rail\./);
    await act(async () => { viewFeed.emit('homes'); });
    const later = await surfaceActions.execute({ operation: 'invoke', action: 'apps.list', arguments: {} });
    assert.deepEqual((later.result as { apps: { name: string; state: string }[] }).apps.map((a) => `${a.name}:${a.state}`), ['Orca:available']);
    const back = await surfaceActions.execute({ operation: 'invoke', action: 'apps.connect', arguments: { app: 'orca' } });
    assert.ok(back.ok, back.message);
    assert.deepEqual(posted, ['/api/homes/myapp/disconnect', '/api/homes/orca/disconnect', '/api/homes/orca/connect']);
    assert.equal(pickedHome(), 'orca', 'connected again and picked: the user asked for its chats');
    const notBuiltIn = await surfaceActions.execute({ operation: 'invoke', action: 'apps.connect', arguments: { app: 'My App' } });
    assert.equal(notBuiltIn.code, 'not_found', 'other apps are connected by their own agent');
  } finally {
    act(() => r.unmount());
  }
});

test("the app's card: the agent's own chat shows live, read-only, while it starts its bridge", async () => {
  store.clear();
  pickHome('orca');
  answer = { homes: [ORCA, { id: 'myapp', name: 'My App', agent: 'codex', state: 'starting', reason: '', setupChat: true }], setup: { message: MESSAGE } };
  setupAnswer = { title: 'Connect yourself to Fire', readOnly: true, messages: [
    { role: 'user', text: 'Connect yourself to Fire.' }, { role: 'assistant', text: 'Building my bridge now (fire-setup-qx7).' }] };
  const r = await mount();
  try {
    act(() => (homeButton(r, 'myapp').props.onClick as () => void)());
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 60)); });
    const card = () => r.root.findByProps({ className: 'fm-menu fm-home-progress' });
    assert.match(textOf(card()), /^My AppConnecting/, 'where it stands, with no "bridge"');
    assert.match(textOf(card()), /Building my bridge now/, "the agent's own chat, live");
    assert.match(textOf(card()), /read-only/i);
    assert.deepEqual(card().findAll((n) => n.props.className === 'fm-setup-who').map(textOf), ['You', 'My App'], 'the person is You, as in Orca');
    assert.equal(card().findAll((n) => n.type === 'li').length, 0, 'no checklist');
  } finally {
    setupAnswer = null;
    act(() => r.unmount());
  }
});

test('Fire without Orca: no Orca on the rail, the first connected app is picked, no Orca menu', async () => {
  store.clear();
  pickHome('orca');
  answer = { homes: [{ id: 'myapp', name: 'My App', agent: 'codex', state: 'connected', reason: '' }], setup: { message: MESSAGE } };
  const r = await mount();
  try {
    assert.equal(homeButton(r, 'orca'), undefined, 'Orca is not on this Mac: not on the rail');
    assert.equal(pickedHome(), 'myapp', 'the default pick is the first connected app');
    assert.equal(homeButton(r, 'myapp').props['aria-pressed'], true);
    assert.equal(r.root.findAll((n) => n.type === 'button' && n.props['aria-label'] === 'Open in Orca').length, 0, 'no Open in Orca');
    assert.equal(r.root.findAll((n) => n.props.className === 'fm-empty').length, 0, 'an app is connected: no empty state');
  } finally {
    act(() => r.unmount());
  }
});

test('Orca reconnecting keeps its place on the rail and the pick, with a busy mark; leaving the rail moves the pick', async () => {
  store.clear();
  pickHome('orca');
  answer = { homes: [{ ...ORCA, state: 'reconnecting', reason: 'Reconnecting to Orca…' },
    { id: 'myapp', name: 'My App', agent: 'codex', state: 'connected', reason: '' }], setup: { message: MESSAGE } };
  const r = await mount();
  try {
    const orca = homeButton(r, 'orca');
    assert.ok(orca, 'a reconnecting Orca stays on the rail');
    assert.equal(orca.props['aria-pressed'], true, 'and stays picked');
    assert.equal(orca.props['data-progress'], 'busy');
    assert.equal(pickedHome(), 'orca');
    answer = { ...answer, homes: [{ ...ORCA, state: 'not connected', reason: "Orca isn't open.", action: 'open-orca' },
      { id: 'myapp', name: 'My App', agent: 'codex', state: 'connected', reason: '' }] };
    await act(async () => { viewFeed.emit('homes'); });
    assert.equal(pickedHome(), 'orca', 'a closed Orca keeps the pick');
    answer = { ...answer, homes: [{ id: 'myapp', name: 'My App', agent: 'codex', state: 'connected', reason: '' }] };
    await act(async () => { viewFeed.emit('homes'); });
    assert.equal(pickedHome(), 'myapp', 'gone from this machine, the pick moves to a connected app');
  } finally {
    act(() => r.unmount());
  }
});

test("Orca reconnecting with no tree yet: the panel says the engine's reason, not that no app is connected", async () => {
  store.clear();
  pickHome('orca');
  answer = { homes: [{ ...ORCA, state: 'reconnecting', reason: 'Reconnecting to Orca…' }], setup: { message: MESSAGE } };
  let r!: R;
  act(() => {
    r = TestRenderer.create(
      <CompanionShell tree={null} treeError="Reconnecting to Orca…" selectedId={null} onSelect={() => {}}><div /></CompanionShell>,
      { createNodeMock: () => ({ style: { setProperty() {}, removeProperty() {} }, getBoundingClientRect: () => ({ width: 1440 }), addEventListener() {}, removeEventListener() {}, contains: () => false }) },
    );
  });
  await settle();
  try {
    assert.equal(r.root.findAll((n) => n.props.className === 'fm-empty').length, 0, 'Orca is on the rail: not "No app is connected"');
    const line = r.root.findAll((n) => n.props.className === 'fm-row fm-row--muted' && n.props.role === 'status')[0];
    assert.ok(line && /Reconnecting to Orca…/.test(textOf(line)), "the engine's own reason");
    assert.equal(r.root.findAll((n: TestRenderer.ReactTestInstance) => n.props.id === 'fm-section-now').length, 0, 'what is working is not known yet: no Now');
    act(() => r.update(<CompanionShell tree={{ capturedAt: 1, selected: null, projects: [] }} treeError={null} selectedId={null} onSelect={() => {}}><div /></CompanionShell>));
    await settle();
    assert.equal(r.root.findAll((n: TestRenderer.ReactTestInstance) => n.props.id === 'fm-section-now').length, 1, 'Now comes with the chats');
  } finally {
    act(() => r.unmount());
  }
});

test('an app on its way is an app: while it starts or waits, the panel never says that no app is connected', async () => {
  for (const state of ['starting', 'waiting']) {
    store.clear();
    pickHome('myapp');
    answer = { homes: [{ id: 'myapp', name: 'My App', agent: 'codex', state, reason: '' }], setup: { message: MESSAGE } };
    const r = await mount();
    try {
      assert.equal(r.root.findAll((n) => n.props.className === 'fm-empty').length, 0, state);
    } finally {
      act(() => r.unmount());
    }
  }
});

test('Orca disconnected but on this Mac: off the rail, and the + card connects it again in one click', async () => {
  store.clear();
  pickHome('orca');
  posted.length = 0;
  answer = { homes: [{ ...ORCA, state: 'available', reason: 'Disconnected.' }, { id: 'myapp', name: 'My App', agent: 'codex', state: 'connected', reason: '' }], setup: { message: MESSAGE } };
  const r = await mount();
  try {
    assert.equal(homeButton(r, 'orca'), undefined, 'a disconnected Orca waits on the + card');
    assert.equal(pickedHome(), 'myapp');
    act(() => (addButton(r).props.onClick as () => void)());
    const card = r.root.findByProps({ className: 'fm-menu fm-connect' });
    assert.match(textOf(card), /Connect Orca/);
    assert.doesNotMatch(textOf(card), /Paste into|Another app/, 'no setup message to paste');
    const connect = card.findAll((n) => n.type === 'button' && textOf(n) === 'Connect Orca')[0];
    await act(async () => { await (connect.props.onClick as () => Promise<void>)(); });
    assert.deepEqual(posted, ['/api/homes/orca/connect']);
    assert.equal(pickedHome(), 'orca', 'picked: the user asked for its chats');
    await act(async () => { viewFeed.emit('homes'); });
    assert.ok(homeButton(r, 'orca'), 'back on the rail');
  } finally {
    act(() => r.unmount());
  }
});

test("the only app can't be reached: the panel says its reason, not that no app is connected", async () => {
  store.clear();
  pickHome('myapp');
  const reason = 'My App is signed out. Sign in to it, then click its icon on the rail.';
  const app = { id: 'myapp', name: 'My App', agent: 'codex', state: 'unreachable', reason };
  answer = { homes: [app], setup: { message: MESSAGE } };
  let r!: R;
  act(() => {
    r = TestRenderer.create(
      <CompanionShell tree={null} treeError={reason} selectedId={null} onSelect={() => {}}><div /></CompanionShell>,
      { createNodeMock: () => ({ style: { setProperty() {}, removeProperty() {} }, getBoundingClientRect: () => ({ width: 1440 }), addEventListener() {}, removeEventListener() {}, contains: () => false }) },
    );
  });
  await settle();
  try {
    const line = () => textOf(r.root.findByProps({ className: 'fm-empty' }));
    assert.equal(line(), reason, 'in full, and nothing else');
    // It stays while Fire tries again by itself.
    answer = { homes: [{ ...app, state: 'starting', cause: 'sign-in' }], setup: { message: MESSAGE } };
    await act(async () => { viewFeed.emit('homes'); });
    assert.equal(line(), reason);
    // A connection that comes with Fire has its own button, beside its own reason.
    answer = { homes: [{ ...app, reason: 'My App didn’t answer. Try again.', action: 'retry' }], setup: { message: MESSAGE } };
    await act(async () => { viewFeed.emit('homes'); });
    assert.equal(line(), 'My App didn’t answer. Try again.Try again');
  } finally {
    act(() => r.unmount());
  }
});

test('Orca closed: the panel says that it is not open, beside its own button', async () => {
  store.clear();
  pickHome('orca');
  const error = "Orca isn't open. Open it and its chats come back here.";
  answer = { homes: [{ ...ORCA, state: 'not connected', reason: 'Open Orca to bring your chats here.', action: 'open-orca' }], setup: { message: MESSAGE } };
  let r!: R;
  act(() => {
    r = TestRenderer.create(
      <CompanionShell tree={null} treeError={error} selectedId={null} onSelect={() => {}}><div /></CompanionShell>,
      { createNodeMock: () => ({ style: { setProperty() {}, removeProperty() {} }, getBoundingClientRect: () => ({ width: 1440 }), addEventListener() {}, removeEventListener() {}, contains: () => false }) },
    );
  });
  await settle();
  try {
    assert.equal(textOf(r.root.findByProps({ className: 'fm-empty' })), `${error}Open Orca`);
  } finally {
    act(() => r.unmount());
  }
});

test('an app that waits for its sign-in is named, so its line is not read with the button above it', async () => {
  store.clear();
  answer = { homes: [
    { id: 'one', name: 'One', agent: 'one', state: 'available', reason: 'Use this agent in Fire.', action: 'connect', builtIn: true },
    { id: 'two', name: 'Two', agent: 'two', state: 'available', reason: 'Finish signing in to connect this account.', action: 'signing-in', builtIn: true },
  ] };
  const r = await mount();
  try {
    assert.match(textOf(r.root.findByProps({ className: 'fm-empty' })), /Connect One.*TwoFinish signing in to connect this account\.Try again/);
  } finally {
    act(() => r.unmount());
  }
});

test('no app connected at all: the panel says so, and the + opens the card when there is one', async () => {
  store.clear();
  pickHome('orca');
  answer = { homes: [] };
  const r = await mount();
  try {
    const empty = r.root.findAll((n) => n.props.className === 'fm-empty');
    assert.equal(empty.length, 1);
    assert.equal(textOf(empty[0]), 'No app is connectedConnect one with Setup on the rail.');
    assert.equal(r.root.findAll((n) => n.type === 'button' && n.props['data-home']).length, 0, 'no app icons');
    assert.equal(addButton(r), undefined, 'homes off and nothing to connect: no +');
    assert.equal(pickedHome(), 'orca', 'nothing to fall back to: the pick stays (per-app stores never meet an empty app)');
  } finally {
    act(() => r.unmount());
  }
});

test("a door's own rail buttons sit beside the +, in the homes' group (Fire's setup button); none by default", async () => {
  store.clear();
  pickHome('orca');
  answer = { homes: [{ ...ORCA, state: 'available', reason: 'Disconnected.' }, { id: 'myapp', name: 'My App', agent: 'codex', state: 'connected', reason: '' }] };
  const plain = await mount();
  try {
    assert.equal(plain.root.findAll((n) => n.props['data-setup-trigger'] !== undefined).length, 0, 'a door without setup passes none');
  } finally {
    act(() => plain.unmount());
  }
  let r!: R;
  act(() => {
    r = TestRenderer.create(
      <CompanionShell tree={null} treeError={null} selectedId={null} onSelect={() => {}}
        railTools={<button type="button" className="fm-icon" aria-label="Run setup" data-setup-trigger="" />}>
        <div />
      </CompanionShell>,
      { createNodeMock: () => ({ style: { setProperty() {}, removeProperty() {} }, getBoundingClientRect: () => ({ width: 1440 }), addEventListener() {}, removeEventListener() {}, contains: () => false }) },
    );
  });
  await settle();
  try {
    const group = r.root.findByProps({ 'aria-label': 'Homes' });
    const labels = group.findAll((n) => n.type === 'button').map((n) => String(n.props['aria-label']));
    assert.deepEqual(labels.slice(-2), ['Connect an agent', 'Run setup'], 'right after the +');
  } finally {
    act(() => r.unmount());
  }
});

test('hooks absent: the rail and panel are as before; present: panel replaces, railLead sits before the homes, homesPick false stops the pick', async () => {
  store.clear();
  pickHome('orca');
  answer = { homes: [ORCA, { id: 'myapp', name: 'My App', agent: 'codex', state: 'connected', reason: '' }] };
  const mountWith = async (extra: Record<string, unknown>): Promise<R> => {
    let renderer!: R;
    act(() => {
      renderer = TestRenderer.create(
        <CompanionShell tree={null} treeError={null} selectedId={null} onSelect={() => {}} {...extra}><div /></CompanionShell>,
        { createNodeMock: () => ({ style: { setProperty() {}, removeProperty() {} }, getBoundingClientRect: () => ({ width: 1440 }), addEventListener() {}, removeEventListener() {}, contains: () => false }) },
      );
    });
    await settle();
    return renderer;
  };
  const plain = await mountWith({});
  try {
    assert.equal(plain.root.findAll((n) => n.props['data-test'] === 'lead').length, 0);
    assert.equal(homeButton(plain, 'myapp').props['aria-pressed'], false);
    assert.equal(homeButton(plain, 'myapp').parent?.props.label, 'My App'); // the rail's name comes from the shared Tooltip
  } finally { act(() => plain.unmount()); }
  const custom = await mountWith({ panel: <i data-test="mine" />, railLead: <b data-test="lead" />, homesPick: false });
  try {
    assert.equal(custom.root.findAll((n) => n.props['data-test'] === 'mine').length > 0, true, 'panel replaces the Orca panel');
    const nav = custom.root.findByProps({ className: 'fm-rail' });
    const kids = nav.children.map((c) => (typeof c === 'string' ? '' : String(c.props['data-test'] ?? c.props.className ?? '')));
    assert.ok(kids.indexOf('lead') > 0 && kids.indexOf('lead') < kids.indexOf('fm-rail-homes'), 'railLead is before the homes');
    assert.ok(kids.indexOf('fm-rail-spacer') > kids.indexOf('fm-rail-homes'), 'the connections follow the app icons; the gap comes after them');
    const mine = homeButton(custom, 'myapp');
    assert.equal(mine.props['aria-pressed'], undefined);
    assert.equal(mine.parent?.props.label, 'My App');
    act(() => { mine.props.onClick?.(); });
    assert.equal(pickedHome(), 'orca', 'no pick');
  } finally { act(() => custom.unmount()); }
});

test('SectionHead: actions absent draws the button alone; present, after the button inside the h2', async () => {
  const { SectionHead, Fold, Caret } = await import('../src/OrcaPanel.tsx');
  assert.ok(Fold && Caret);
  const one = TestRenderer.create(<SectionHead title="T" count="1" open onToggle={() => {}} />);
  assert.equal(one.root.findByType('h2').children.length, 1);
  const two = TestRenderer.create(<SectionHead title="T" count="1" open onToggle={() => {}} actions={<i data-test="a" />} />);
  const kids = two.root.findByType('h2').children;
  assert.equal(kids.length, 2);
  assert.equal((kids[0] as TestRenderer.ReactTestInstance).type, 'button');
  assert.equal((kids[1] as TestRenderer.ReactTestInstance).props['data-test'], 'a');
});

test('PanelHead: every connected app\'s page has the one head, its name and its buttons; Orca\'s page keeps its own', async () => {
  const { PanelHead } = await import('../src/PanelHead.tsx');
  const draw = (id: string) => TestRenderer.create(<PanelHead home={{ id }} title="Files" note="3 files" own={<i data-test="own" />}><button>Refresh</button></PanelHead>);
  const app = draw('an-app-nobody-knows');
  assert.equal(app.root.findByProps({ className: 'fm-panel-head' }).findByType('h2').children[0], 'Files');
  assert.equal(app.root.findByType('p').children[0], '3 files');
  assert.equal(app.root.findAllByType('button').length, 1);
  assert.equal(app.root.findAllByProps({ 'data-test': 'own' }).length, 0);
  const orca = draw('orca');
  assert.equal(orca.root.findAllByProps({ className: 'fm-panel-head' }).length, 0);
  assert.equal(orca.root.findAllByProps({ 'data-test': 'own' }).length, 1);
});

test('the picked home declares its section order and each button opens its view in the side panel', async () => {
  pickHome('orca');
  answer = { homes: [
    { ...ORCA, sections: [
      { id: 'workspaces', label: 'Workspaces', icon: 'folders', view: 'workspace-tree' },
      { id: 'tasks', label: 'Tasks', icon: 'list', view: 'orca.tasks' },
      { id: 'agents', label: 'Agents', icon: 'agents', view: 'orca.agents' },
    ] },
    { id: 'myapp', name: 'My App', agent: 'codex', state: 'connected', sections: [
      { id: 'tasks', label: 'My Tasks', icon: 'checklist', view: 'myapp.tasks' },
    ] },
  ] };
  const fixture = (homeSectionViews?: HomeSectionViews) => (
    <CompanionShell tree={null} treeError={null} selectedId={null} onSelect={() => {}} homeSectionViews={homeSectionViews}>
      <div />
    </CompanionShell>
  );
  const views = {
    orca: { 'orca.tasks': ({ home, section }: HomeSectionViewProps) => <span>{home.name} / {section.label}</span> },
    myapp: { 'myapp.tasks': () => <span>My Tasks</span> },
  };
  let r!: R;
  act(() => {
    r = TestRenderer.create(fixture(views), {
      createNodeMock: () => ({ style: { setProperty() {}, removeProperty() {} }, getBoundingClientRect: () => ({ width: 1440 }), addEventListener() {}, removeEventListener() {}, contains: () => false }),
    });
  });
  await settle();
  const button = (label: string) => railButtons(r).find((node) => node.props['aria-label'] === label)!;
  const host = () => r.root.findAllByProps({ 'data-home-section-view': 'tasks' })[0];
  try {
    assert.deepEqual(railButtons(r).slice(0, 4).map((node) => node.props['aria-label']),
      ['Show panel', "Orca's chats", "My App's chats", 'Tasks'], 'the logos first, then the picked app’s pages');
    assert.equal(button('Workspaces'), undefined, 'the logo opens the list: no button of its own');
    act(() => button('Tasks').props.onClick());
    assert.equal(button('Hide panel').props['aria-pressed'], true);
    assert.equal(button('Tasks').props['aria-pressed'], true);
    assert.match(textOf(host()), /Orca \/ Tasks/);
    assert.equal(button('Agents'), undefined);
    act(() => button('Tasks').props.onClick());
    assert.equal(host(), undefined, 'pressed again: back to the list');
    assert.ok(r.root.findByProps({ 'aria-label': 'Orca chats' }));

    act(() => button("My App's chats").props.onClick());
    assert.equal(button('Tasks'), undefined);
    act(() => button('My Tasks').props.onClick());
    assert.equal(host().props['data-home'], 'myapp');
    act(() => button("Orca's chats").props.onClick());
    assert.ok(button('Tasks'));
    assert.equal(host(), undefined);

    act(() => r.update(fixture()));
    assert.equal(button('Tasks'), undefined, 'other doors do not opt in to the section slot');
  } finally {
    act(() => r.unmount());
    answer = { homes: [ORCA] };
  }
});

test('Orca section declarations follow desktop settings, folder scope, Git scope and SSH scope', async () => {
  const { sectionVisible } = await import('../src/HomeSections.tsx');
  const section = { id: 'check', label: 'Checks', icon: 'checklist', view: 'checks' };
  const folder = { id: 'folder:a', kind: 'folder' } as const;
  const plainFolder = { id: 'repo::b', kind: 'folder' } as const;
  const sshGit = { id: 'repo::c', kind: 'worktree', railSsh: true } as const;
  assert.equal(sectionVisible({ ...section, setting: { key: 'show', default: false } }, undefined, { show: true }), true);
  assert.equal(sectionVisible({ ...section, setting: { key: 'show', default: true } }, undefined, { show: false }), false);
  assert.equal(sectionVisible({ ...section, setting: { key: 'show', default: false } }, undefined, {}), false);
  assert.equal(sectionVisible({ ...section, scope: 'folder' }, folder, {}), true);
  assert.equal(sectionVisible({ ...section, scope: 'folder' }, plainFolder, {}), false);
  assert.equal(sectionVisible({ ...section, scope: 'source-control' }, folder, {}), true);
  assert.equal(sectionVisible({ ...section, scope: 'source-control' }, plainFolder, {}), false);
  assert.equal(sectionVisible({ ...section, scope: 'git' }, folder, {}), false);
  assert.equal(sectionVisible({ ...section, scope: 'git' }, sshGit, {}), true);
  assert.equal(sectionVisible({ ...section, scope: 'git' }, undefined, {}), true);
  assert.equal(sectionVisible({ ...section, scope: 'ssh' }, sshGit, {}), true);
  assert.equal(sectionVisible({ ...section, scope: 'ssh' }, folder, {}), false);
});

test('Fire rail choices take precedence over app defaults and still respect workspace scope', async () => {
  const { sectionVisible } = await import('../src/HomeSections.tsx');
  const section = { id: 'skills', label: 'Skills', icon: 'book', view: 'skills' };
  assert.equal(sectionVisible({ ...section, railVisible: false }, undefined), false);
  assert.equal(sectionVisible({ ...section, railVisible: true, setting: { key: 'show', default: false } }, undefined), true);
  assert.equal(sectionVisible({ ...section, railVisible: true, scope: 'ssh' }, undefined), false);
});

test('Orca separates project controls, global navigation, and the right workspace tools', async () => {
  store.set('fire.panel-open', 'open');
  pickHome('orca');
  answer = { homes: [{ ...ORCA, sections: [
    { id: 'workspaces', label: 'Workspaces', icon: 'folders', view: 'workspace-tree' },
    { id: 'search', label: 'Search', icon: 'search', view: 'search', placement: 'top' },
    { id: 'tasks', label: 'Tasks', icon: 'list', view: 'tasks' },
    { id: 'automations', label: 'Automations', icon: 'calendar', view: 'automations' },
    { id: 'agent-dashboard', label: 'Agent dashboard', icon: 'dashboard', view: 'agent-dashboard' },
    { id: 'activity', label: 'Activity', icon: 'activity', view: 'activity', placement: 'project-header' },
    { id: 'workspace-board', label: 'Workspace Board', icon: 'board', view: 'board', placement: 'project-footer' },
    { id: 'explorer', label: 'Explorer', icon: 'files', view: 'explorer', placement: 'right' },
    { id: 'agents', label: 'Agents', icon: 'agents', view: 'agents', placement: 'right' },
  ] }] };
  const View = ({ section }: HomeSectionViewProps) => <p>{section.label} view</p>;
  const r = TestRenderer.create(
    <CompanionShell tree={{ capturedAt: 0, selected: null, projects: [],
      sidebar: { activeWorkspace: null, statuses: [], preferences: {} } }}
      treeError={null} selectedId={null} onSelect={() => {}} refreshTree={async () => {}}
      homeSectionViews={{ orca: { search: View, tasks: View, automations: View, 'agent-dashboard': View, activity: View, board: View, explorer: View, agents: View } }}>
      <div />
    </CompanionShell>,
    { createNodeMock: () => ({ style: { setProperty() {}, removeProperty() {} }, getBoundingClientRect: () => ({ width: 1440 }), addEventListener() {}, removeEventListener() {} }) },
  );
  await settle();
  const sectionButtons = (node: TestRenderer.ReactTestInstance) => node
    .findAll((n) => n.type === 'button' && n.props['data-home-section'])
    .map((n) => n.props['aria-label']);
  const button = (label: string) => r.root.find((n) => n.type === 'button' && n.props['aria-label'] === label);
  const projects = () => r.root.findByProps({ 'aria-label': 'Orca chats' });
  try {
    // Every page this Fire has a view for, in Orca's order; one it has no view for (Skills and Artifacts here) is not offered.
    assert.deepEqual(sectionButtons(r.root.findByProps({ className: 'fm-rail' })),
      ['Search', 'Tasks', 'Automations', 'Agent dashboard']);
    // Search above the logos, the other pages under them.
    const order = r.root.findByProps({ className: 'fm-rail' })
      .findAll((n) => n.type === 'button' && (n.props['data-home-section'] || n.props['data-home'])).map((n) => n.props['aria-label']);
    assert.deepEqual(order, ['Search', "Orca's chats", 'Tasks', 'Automations', 'Agent dashboard']);
    assert.equal(r.root.findAllByProps({ 'aria-label': 'Filter chats' }).length, 1);
    assert.equal(r.root.findAllByProps({ 'aria-label': 'Switch worktree' }).length, 0);
    assert.equal(projects().findAllByProps({ id: 'fm-section-now' }).length, 0);
    const header = projects().findByProps({ className: 'fm-project-band fm-section-band' });
    assert.deepEqual(sectionButtons(header), ['Activity']);
    assert.ok(header.findByProps({ 'aria-label': 'Filter workspaces' }));
    assert.ok(header.findByProps({ 'aria-label': 'Workspace options' }));
    assert.ok(header.findByProps({ 'aria-label': 'Collapse all projects' }));
    assert.deepEqual(sectionButtons(projects().findByProps({ className: 'fm-project-footer' })), ['Workspace Board']);

    const right = r.root.findByProps({ 'aria-label': 'Orca workspace tools' });
    assert.deepEqual(sectionButtons(right), ['Explorer', 'Agents']);
    for (const label of ['Explorer', 'Activity', 'Workspace Board', 'Filter workspaces', 'Workspace options', 'Collapse all projects']) {
      assert.equal(button(label).props.title, undefined, label);
      assert.equal(typeof button(label).props.onPointerEnter, 'function', label);
    }
    const leftSash = () => r.root.findByProps({ 'data-sash-size': 'panel-width' });
    const rightSash = () => r.root.findByProps({ 'data-sash-size': 'tools-width' });
    assert.equal(leftSash().props['data-sash-side'], 'start');
    assert.equal(r.root.findAllByProps({ 'data-sash-size': 'tools-width' }).length, 0);
    act(() => button('Explorer').props.onClick());
    assert.ok(projects());
    assert.match(textOf(r.root.findByProps({ 'aria-label': 'Orca · Explorer' })), /Explorer view/);
    assert.equal(rightSash().props['data-sash-side'], 'end');
    const mountedToolsSash = rightSash();
    act(() => button('Agents').props.onClick());
    assert.match(textOf(r.root.findByProps({ 'aria-label': 'Orca · Agents' })), /Agents view/);
    assert.equal(rightSash(), mountedToolsSash);
    assert.equal(leftSash().props['data-sash-side'], 'start');
    act(() => button('Agents').props.onClick());
    assert.equal(r.root.findAllByProps({ 'data-sash-size': 'tools-width' }).length, 0);
    act(() => button('Activity').props.onClick());
    assert.match(textOf(projects()), /Activity view/);
    act(() => button('Activity').props.onClick());
    assert.doesNotMatch(textOf(projects()), /Activity view/);
  } finally {
    act(() => r.unmount());
    answer = { homes: [ORCA] };
  }
});

test('a page above the logos stays there whichever app is picked, and opens in its own app', async () => {
  store.set('fire.panel-open', 'open');
  pickHome('other');
  answer = { homes: [{ ...ORCA, sections: [
    { id: 'workspaces', label: 'Workspaces', icon: 'folders', view: 'workspace-tree' },
    { id: 'find', label: 'Find', icon: 'search', view: 'find', placement: 'top' },
  ] }, { ...ORCA, id: 'other', name: 'Other', sections: [{ id: 'jobs', label: 'Jobs', icon: 'list', view: 'jobs' }] }] };
  const View = ({ home, section }: HomeSectionViewProps) => <p>{home.name} {section.label} view</p>;
  const r = TestRenderer.create(
    <CompanionShell tree={{ capturedAt: 0, selected: null, projects: [] }}
      treeError={null} selectedId={null} onSelect={() => {}} refreshTree={async () => {}}
      homeSectionViews={{ orca: { find: View }, other: { jobs: View } }}>
      <div />
    </CompanionShell>,
    { createNodeMock: () => ({ style: { setProperty() {}, removeProperty() {} }, getBoundingClientRect: () => ({ width: 1440 }), addEventListener() {}, removeEventListener() {} }) },
  );
  await settle();
  const rail = () => r.root.findByProps({ className: 'fm-rail' })
    .findAll((n) => n.type === 'button' && (n.props['data-home-section'] || n.props['data-home']));
  try {
    assert.deepEqual(rail().map((n) => n.props['aria-label']), ['Find', "Orca's chats", "Other's chats", 'Jobs']);
    act(() => rail()[0]!.props.onClick());
    await settle();
    assert.match(textOf(r.root.findByProps({ 'aria-label': 'Orca · Find' })), /Orca Find view/);
    assert.deepEqual(rail().map((n) => n.props['aria-label']), ['Find', "Orca's chats", "Other's chats"]);
  } finally {
    act(() => r.unmount());
    pickHome('orca');
    answer = { homes: [ORCA] };
  }
});

test('on a phone, a tap on the row of the chat already open puts the sheet over it away', async () => {
  store.clear();
  pickHome('orca');
  answer = { homes: [ORCA] };
  const wide = scope.matchMedia;
  scope.matchMedia = (query: string) => ({ matches: true, media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });
  const chat = { sessionId: 'codex_open', title: 'The open chat', agent: 'codex', state: 'done', background: false, selectable: true, lastActiveAt: 1 };
  const tree = { capturedAt: 1, selected: null, projects: [{ id: 'p', name: 'work', workspaces: [{ id: 'p::/w', name: 'work', chats: [chat] }] }] };
  const picked: string[] = [];
  let r!: R;
  act(() => {
    r = TestRenderer.create(<CompanionShell tree={tree as never} treeError={null} selectedId="codex_open" onSelect={(id) => picked.push(id)}><div /></CompanionShell>,
      { createNodeMock: () => ({ style: { setProperty() {}, removeProperty() {} }, dataset: {}, blur() {}, getBoundingClientRect: () => ({ width: 390 }), addEventListener() {}, removeEventListener() {}, contains: () => false }) });
  });
  await settle();
  try {
    const sheet = () => r.root.findAll((node) => typeof node.type === 'string' && 'data-sheet' in node.props)[0].props['data-sheet'];
    act(() => r.root.findAll((node) => node.type === 'button' && String(node.props.className).includes('fm-phone-sheet-button'))[0].props.onClick({ currentTarget: { blur() {} } }));
    assert.equal(sheet(), 'open');
    act(() => r.root.findAll((node) => node.type === 'button' && node.props['data-session-id'] === 'codex_open')[0].props.onClick({ currentTarget: { blur() {} } }));
    assert.equal(sheet(), 'closed');
    assert.deepEqual(picked, [], 'the chat is open already');
  } finally { act(() => r.unmount()); scope.matchMedia = wide; }
});
