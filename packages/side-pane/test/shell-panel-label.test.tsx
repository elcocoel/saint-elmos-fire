// The rail's panel button names what it will do. Until the person toggles it the panel is 'auto': open
// on a wide window, hidden on a narrow one (< 53.75rem). The button read "Hide panel" (and pressed) on a narrow window,
// where the panel was hidden and a click showed it.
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

// A browser-ish window: storage (the shell keeps its state per browser) and a media query the test can move.
const store = new Map<string, string>();
const listeners = new Set<() => void>();
let wide = false;
const scope = globalThis as Record<string, unknown>;
scope.localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); }, removeItem: (k: string) => { store.delete(k); } };
scope.window = globalThis;
scope.matchMedia = (query: string) => ({
  // a desktop window: never the phone (phone.ts's touch query); the panel's own query moves with `wide`
  get matches() { return query.includes('hover: none') ? false : query.includes('min-width') ? wide : !wide; },
  media: query,
  addEventListener: (_: string, fn: () => void) => listeners.add(fn),
  removeEventListener: (_: string, fn: () => void) => listeners.delete(fn),
  addListener: (fn: () => void) => listeners.add(fn),
  removeListener: (fn: () => void) => listeners.delete(fn),
});
scope.requestAnimationFrame ??= (fn: () => void) => setTimeout(fn, 0);
// The panel's width fits itself on window resizes (panel-width.ts).
scope.addEventListener ??= () => {};
scope.removeEventListener ??= () => {};
// The sash reads the panel's token sizes; none here.
scope.getComputedStyle = () => ({ getPropertyValue: () => '', fontSize: '16px' });
scope.document ??= { documentElement: {}, getElementById: () => null };

const { CompanionShell } = await import('../src/CompanionShell.tsx');

function panelButton(renderer: TestRenderer.ReactTestRenderer) {
  return renderer.root.find((n) => n.type === 'button' && /panel/.test(String(n.props['aria-label'])));
}

function mount() {
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => {
    renderer = TestRenderer.create(
      <CompanionShell tree={null} treeError={null} selectedId={null} onSelect={() => {}}>
        <div />
      </CompanionShell>,
      { createNodeMock: () => ({ style: { setProperty() {}, removeProperty() {} }, getBoundingClientRect: () => ({ width: 1440 }), addEventListener() {}, removeEventListener() {} }) },
    );
  });
  return renderer;
}

test('a narrow window: the panel is hidden, so the button offers to show it', () => {
  store.clear();
  wide = false;
  const renderer = mount();
  assert.equal(panelButton(renderer).props['aria-label'], 'Show panel');
  assert.equal(panelButton(renderer).props['aria-pressed'], false);
  act(() => (panelButton(renderer).props.onClick as () => void)());
  assert.equal(panelButton(renderer).props['aria-label'], 'Hide panel', 'shown now');
  act(() => renderer.unmount());
});

test('a wide window: the panel shows, the button offers to hide it; the words follow a resize', () => {
  store.clear();
  wide = true;
  const renderer = mount();
  assert.equal(panelButton(renderer).props['aria-label'], 'Hide panel');
  wide = false;
  act(() => { for (const fn of listeners) fn(); });
  assert.equal(panelButton(renderer).props['aria-label'], 'Show panel', 'narrowed: auto hides it');
  act(() => renderer.unmount());
});
