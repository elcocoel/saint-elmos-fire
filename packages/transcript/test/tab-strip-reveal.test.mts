// A pane's active tab past the strip's end stayed out of sight (the strip hides its scrollbar). The
// strip now scrolls just enough to show it, as Orca's revealTabStripSlot does (start edge first).
import assert from 'node:assert/strict';
import test from 'node:test';

import { revealScrollDelta } from '../src/orca/components/tab-bar/tab-strip-reveal.ts';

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
