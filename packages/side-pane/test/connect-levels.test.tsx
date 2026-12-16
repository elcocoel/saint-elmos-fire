// An app's card (Fire shows what flows through and imposes nothing): where it stands, what it offers, what
// it doesn't and why in its bridge's words, and what its bridge last sent back when something didn't work. No checklist,
// no levels, nothing opened by itself. Disconnect is immediate; the + card says it works from an agent on this Mac.
import assert from 'node:assert/strict';
import test from 'node:test';

import { register } from 'node:module';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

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
scope.matchMedia = (query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });
scope.requestAnimationFrame ??= (fn: () => void) => setTimeout(fn, 0);
scope.addEventListener ??= () => {};
scope.removeEventListener ??= () => {};
scope.getComputedStyle = () => ({ getPropertyValue: () => '', fontSize: '16px' });
scope.document = { documentElement: {}, getElementById: () => null, visibilityState: 'visible', addEventListener() {}, removeEventListener() {} };

const ORCA = { id: 'orca', name: 'Orca', agent: 'orca', state: 'connected', reason: '', builtIn: true };
let answer: Record<string, unknown> = { homes: [ORCA] };
// A POST to /disconnect waits until the test answers it (release), so the rail can be seen before the engine has said.
let release: ((outcome: { ok: boolean; error?: string }) => void) | null = null;
scope.fetch = async (url: string, init?: { method?: string }) => {
  if (init?.method === 'POST' && url.endsWith('/disconnect')) {
    const outcome = await new Promise<{ ok: boolean; error?: string }>((resolve) => { release = resolve; });
    if (outcome.ok) answer = { homes: [ORCA] };
    return { ok: outcome.ok, status: outcome.ok ? 200 : 500, json: async () => (outcome.ok ? { ok: true, id: 'myapp', name: 'My App' } : { error: outcome.error }) };
  }
  return { ok: url === '/api/homes', status: url === '/api/homes' ? 200 : 404, json: async () => (url === '/api/homes' ? answer : {}) };
};

const { CompanionShell } = await import('../src/CompanionShell.tsx');
const { pickedHome, pickHome } = await import('@elmo/orca-client/homes');

type R = TestRenderer.ReactTestRenderer;
const textOf = (node: TestRenderer.ReactTestInstance): string =>
  node.children.map((c) => (typeof c === 'string' ? c : textOf(c))).join('');
const homeButton = (r: R, id: string) => r.root.findAll((n) => n.type === 'button' && n.props['data-home'] === id)[0];
const nodeMock = { createNodeMock: () => ({ style: { setProperty() {}, removeProperty() {} }, getBoundingClientRect: () => ({ width: 1440 }), addEventListener() {}, removeEventListener() {}, contains: () => false }) };

async function wait(ms: number) {
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); });
}

const myapp = (extra: Record<string, unknown>) => ({ id: 'myapp', name: 'My App', agent: 'codex', reason: '', ...extra });

test("a connected app's card says what's coming through: what it offers, what it doesn't and why, its bridge's last words", async () => {
  store.clear();
  pickHome('orca');
  answer = { homes: [ORCA, myapp({ state: 'connected', switchedOn: ['see', 'drive', 'answer', 'settings', 'start', 'usage'],
    notOffered: { reveal: 'Not mapped yet in this bridge.', git: 'Not mapped yet in this bridge.', crew: 'My App has no crew.' },
    lastError: { text: 'No running turn.', at: '2026-11-19T15:00:00Z' } })] };
  let r!: R;
  act(() => { r = TestRenderer.create(<CompanionShell tree={null} treeError={null} selectedId={null} onSelect={() => {}}><div /></CompanionShell>, nodeMock); });
  await wait(30);
  try {
    assert.equal(homeButton(r, 'myapp').props['data-progress'], undefined, 'connected: no ring');
    act(() => (homeButton(r, 'myapp').props.onContextMenu as (e: unknown) => void)({ preventDefault() {}, currentTarget: { offsetTop: 40 } }));
    const item = r.root.findAll((n) => n.type === 'button' && n.props.role === 'menuitem' && textOf(n) === "Status")[0];
    assert.ok(item, "the menu offers the app's card");
    act(() => (item.props.onClick as () => void)());
    const card = textOf(r.root.findByProps({ className: 'fm-menu fm-home-progress' }));
    assert.match(card, /Connected/);
    assert.match(card, /Offers: chats, sending, queue, stop, approvals, settings, new chats, how full the context is/);
    assert.match(card, /Not offered: open in the app, git/, 'one line per reason');
    assert.match(card, /Not offered: the crew/);
    assert.match(card, /Last error: No running turn\./);
    assert.doesNotMatch(card, /check|held back|required|layer/i);
    assert.equal(r.root.findAll((n) => n.props.className === 'fm-menu fm-home-menu fm-has-corner-close').length, 0, 'the menu closed');
  } finally {
    act(() => r.unmount());
  }
});

test('Disconnect is immediate: the icon leaves the rail as the click lands, and comes back with the error in words if the engine says no', async () => {
  store.clear();
  pickHome('myapp');
  answer = { homes: [ORCA, myapp({ state: 'connected' })] };
  let r!: R;
  act(() => { r = TestRenderer.create(<CompanionShell tree={null} treeError={null} selectedId={null} onSelect={() => {}}><div /></CompanionShell>, nodeMock); });
  await wait(30);
  const menuItem = (label: string) => r.root.findAll((n) => n.type === 'button' && n.props.role === 'menuitem' && textOf(n) === label)[0];
  const confirm = () => r.root.findAll((n) => n.type === 'button' && String(n.props.className).includes('fm-home-menu-go'))[0];
  try {
    act(() => (homeButton(r, 'myapp').props.onContextMenu as (e: unknown) => void)({ preventDefault() {}, currentTarget: { offsetTop: 40 } }));
    act(() => (menuItem('Disconnect My App').props.onClick as () => void)());
    act(() => { void (confirm().props.onClick as () => unknown)(); });
    assert.equal(homeButton(r, 'myapp'), undefined, 'off the rail at once, before the engine has answered');
    assert.equal(pickedHome(), 'orca', 'the panel moves to the next app at once');
    assert.equal(r.root.findAll((n) => n.props.className === 'fm-menu fm-home-menu fm-has-corner-close').length, 0, 'the menu closed');
    await act(async () => { release?.({ ok: false, error: 'Its entry could not be removed: permission denied.' }); await new Promise((resolve) => setTimeout(resolve, 20)); });
    assert.ok(homeButton(r, 'myapp'), 'back on the rail when the engine says no');
    assert.equal(pickedHome(), 'myapp', 'and picked again, as it was');
    const menu = r.root.findByProps({ className: 'fm-menu fm-home-menu fm-has-corner-close' });
    assert.match(textOf(menu), /Its entry could not be removed: permission denied\./, 'the error, in words, beside its icon');
    // The successful reply removes the entry. The refreshed snapshot keeps it off the rail.
    act(() => { void (confirm().props.onClick as () => unknown)(); });
    await act(async () => { release?.({ ok: true }); await new Promise((resolve) => setTimeout(resolve, 20)); });
    assert.equal(homeButton(r, 'myapp'), undefined);
    assert.equal(pickedHome(), 'orca', 'the pick stays with the next app');
    assert.equal((answer.homes as unknown[]).length, 1);
  } finally {
    act(() => r.unmount());
  }
});
