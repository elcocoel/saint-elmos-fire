// A pane's active tab past the strip's end stayed out of sight (the strip hides its scrollbar). The
// strip now scrolls just enough to show it, as Orca's revealTabStripSlot does (start edge first).
import assert from 'node:assert/strict';
import test from 'node:test';

import { createElement } from 'react';
import { act, create } from 'react-test-renderer';

import { revealScrollDelta, useTabStripReveal } from '../src/orca/components/tab-bar/tab-strip-reveal.ts';

// A strip from x=312 to x=1382 (1070 px wide), as measured at 1440 px with nine tabs.
const VIEW_LEFT = 312;
const WIDTH = 1070;

test('a tab past the end scrolls in by exactly what is hidden (the ninth tab at 1464-1608)', () => {
  assert.equal(revealScrollDelta(VIEW_LEFT, WIDTH, 1464, 1608), 1608 - (VIEW_LEFT + WIDTH));
});

test('a tab before the start scrolls back to show its start', () => {
  assert.equal(revealScrollDelta(VIEW_LEFT, WIDTH, 200, 344), 200 - VIEW_LEFT);
});

test('a tab in view does not move the strip', () => {
  assert.equal(revealScrollDelta(VIEW_LEFT, WIDTH, 400, 544), 0);
  assert.equal(revealScrollDelta(VIEW_LEFT, WIDTH, VIEW_LEFT, VIEW_LEFT + WIDTH), 0);
});

test('a tab wider than the strip shows its start (Orca: the smaller of the two moves)', () => {
  assert.equal(revealScrollDelta(VIEW_LEFT, WIDTH, 1400, 1400 + 2000), 1400 - VIEW_LEFT);
});

test('the open tab comes back in view when the strip gets narrower', async () => {
  const before = globalThis.ResizeObserver;
  let resized!: (width: number) => void;
  globalThis.ResizeObserver = class {
    constructor(heard: (entries: unknown[]) => void) { resized = (width) => heard([{ contentRect: { width } }]); }
    observe() {} unobserve() {} disconnect() {}
  } as unknown as typeof ResizeObserver;
  (globalThis as { CSS?: unknown }).CSS ??= { escape: (text: string) => text };
  const strip = { scrollLeft: 0, clientLeft: 0, clientWidth: 600, scrollWidth: 600, children: [] as unknown[], addEventListener() {}, removeEventListener() {},
    getBoundingClientRect: () => ({ left: 0 }), querySelector: () => strip.children[3] };
  strip.children = [0, 1, 2, 3].map((at) => {
    const slot = { closest: () => slot, getBoundingClientRect: () => ({ left: at * 150 - strip.scrollLeft, width: 150 }) };
    return slot;
  });
  const Strip = () => { useTabStripReveal({ current: strip as unknown as HTMLElement }, 'd', 4); return null; };
  let view!: { unmount: () => void };
  await act(async () => { view = create(createElement(Strip)); });
  resized(600);
  strip.clientWidth = 300;
  resized(300);
  await new Promise((done) => setTimeout(done, 120));
  assert.equal(strip.scrollLeft, 300, 'the last tab shows whole');
  await act(async () => view.unmount());
  globalThis.ResizeObserver = before;
});
