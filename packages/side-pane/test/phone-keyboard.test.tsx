// The on-screen keyboard never changes Fire's layout class. On an iPad the keyboard shortens the page (the iOS app keeps
// the keyboard's region; the page asks for interactive-widget=resizes-content): a maximised 13-inch iPad goes from 1000
// to 633 points, which once read as a phone and collapsed two panes, the rail and the panel into one chat (phone.ts).
// The window here answers media queries from its own size, the way WebKit does, so the rule is tested as the page runs it.
import assert from 'node:assert/strict';
import test from 'node:test';

import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

type Device = { touch: boolean; width: number; height: number; screen: [number, number] };
let device: Device = { touch: false, width: 1440, height: 900, screen: [1440, 900] };
const lists = new Set<{ fire(): void }>();

// One media query feature against the device: enough of CSS for the phone rule and anything like it.
function feature(text: string): boolean {
  const [name, raw] = text.replace(/[()]/g, '').split(':').map((part) => part.trim());
  const px = raw?.endsWith('rem') ? parseFloat(raw) * 16 : parseFloat(raw ?? '');
  switch (name) {
    case 'hover': return raw === 'none' ? device.touch : !device.touch;
    case 'pointer': return raw === 'coarse' ? device.touch : !device.touch;
    case 'max-width': return device.width <= px;
    case 'min-width': return device.width >= px;
    case 'max-height': return device.height <= px;
    case 'min-height': return device.height >= px;
    default: throw new Error(`the test window does not know ${text}`);
  }
}
const evaluate = (query: string) => query.split(',').some((part) => part.trim().split(/\s+and\s+/).every(feature));

const scope = globalThis as Record<string, unknown>;
scope.window = globalThis;
scope.matchMedia = (query: string) => {
  const listeners = new Set<() => void>();
  let last = evaluate(query);
  const list = {
    media: query,
    get matches() { return evaluate(query); },
    addEventListener: (_: string, fn: () => void) => { listeners.add(fn); lists.add(list); },
    removeEventListener: (_: string, fn: () => void) => listeners.delete(fn),
    fire() { const now = evaluate(query); if (now !== last) { last = now; for (const fn of listeners) fn(); } },
  };
  return list;
};
Object.defineProperty(scope, 'screen', { configurable: true, get: () => ({ width: device.screen[0], height: device.screen[1] }) });
const marks = new Set<string>();
scope.document = { documentElement: { setAttribute: (name: string) => marks.add(name), removeAttribute: (name: string) => marks.delete(name) } };

const { usePhone } = await import('../src/phone.ts');

function Probe() { usePhone(); return null; }

/** Opens the page on a device, then brings the keyboard up: the page loses `keyboard` points of height. */
function typeOn(start: Device, keyboard: number): { before: boolean; during: boolean; after: boolean } {
  device = start;
  marks.clear();
  lists.clear();
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => { renderer = TestRenderer.create(<Probe />); });
  const before = marks.has('data-phone');
  const resize = (height: number) => act(() => { device = { ...device, height }; for (const list of lists) list.fire(); });
  resize(start.height - keyboard);
  const during = marks.has('data-phone');
  resize(start.height);
  const after = marks.has('data-phone');
  act(() => renderer.unmount());
  return { before, during, after };
}

const IPAD_13 = [1024, 1366] as [number, number];
const IPAD_11 = [834, 1194] as [number, number];
const IPAD_MINI = [744, 1133] as [number, number];

test('the iPad keeps its layout while the full keyboard is up, in every window state', () => {
  const states: Array<[string, Device, number]> = [
    ['13-inch, maximised (below the status band)', { touch: true, width: 1366, height: 1000, screen: IPAD_13 }, 367],
    ['13-inch, Full Screen Apps', { touch: true, width: 1366, height: 1024, screen: IPAD_13 }, 367],
    ['13-inch, a small window', { touch: true, width: 980, height: 720, screen: IPAD_13 }, 300],
    ['13-inch, portrait', { touch: true, width: 1024, height: 1342, screen: IPAD_13 }, 330],
    ['11-inch, maximised', { touch: true, width: 1194, height: 810, screen: IPAD_11 }, 400],
    ['mini, landscape', { touch: true, width: 1133, height: 720, screen: IPAD_MINI }, 400],
  ];
  for (const [name, start, keyboard] of states) {
    assert.deepEqual(typeOn(start, keyboard), { before: false, during: false, after: false }, name);
  }
});

test('a phone stays a phone with the keyboard up, in either orientation', () => {
  assert.deepEqual(typeOn({ touch: true, width: 402, height: 874, screen: [402, 874] }, 336), { before: true, during: true, after: true }, 'portrait');
  assert.deepEqual(typeOn({ touch: true, width: 874, height: 402, screen: [402, 874] }, 200), { before: true, during: true, after: true }, 'landscape');
});

test('an iPad window as narrow as a phone keeps the phone layout, keyboard or not', () => {
  assert.deepEqual(typeOn({ touch: true, width: 375, height: 1000, screen: IPAD_13 }, 367), { before: true, during: true, after: true });
});

test('a Mac is never a phone, however small its window', () => {
  assert.deepEqual(typeOn({ touch: false, width: 400, height: 300, screen: [1512, 982] }, 0), { before: false, during: false, after: false });
});
