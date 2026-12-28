// The iPad app's own message box lets go of the keyboard (keyboard.ts, setAppField): as with a field of the page's own,
// the page stands as it was until the keyboard has gone. Its usage line came back in the middle of the tap that took the
// cursor away, and iOS then gives that tap no click: the first tap on anything only put the keyboard away.
import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

const scope = globalThis as Record<string, unknown>;
const win = new EventTarget();
const marks = new Set<string>();
Object.assign(scope, {
  window: Object.assign(win, { innerWidth: 834, innerHeight: 1186, visualViewport: null, matchMedia: () => ({ matches: true }) }),
  document: Object.assign(new EventTarget(), {
    activeElement: null, documentElement: { setAttribute: (name: string) => marks.add(name), removeAttribute: (name: string) => marks.delete(name) },
  }),
});
const { setAppField, useKeyboard } = await import('../src/keyboard.ts');
function Probe() { useKeyboard(); return null; }
const up = () => marks.has('data-keyboard');

test('the page keeps its place until the app\'s keyboard has gone', async () => {
  let view!: TestRenderer.ReactTestRenderer;
  act(() => { view = TestRenderer.create(<Probe />); });
  const high = (height: number) => { (win as unknown as { innerHeight: number }).innerHeight = height; act(() => { win.dispatchEvent(new Event('resize')); }); };
  act(() => setAppField(true, true));
  high(800);
  assert.equal(up(), true);
  act(() => setAppField(false));
  assert.equal(up(), true, 'inside the tap nothing moves');
  await act(() => new Promise((done) => setTimeout(done, 20)));
  assert.equal(up(), true, 'nor a moment later, when its click comes');
  high(1186);
  assert.equal(up(), false, 'the page has its height back');
  act(() => view.unmount());
});
