// What opens beside a button stays with it when it moves with no resize and no scroll: the chat is carried by a
// transform while a phone's keyboard goes, and the menu of a queued message stood where its button had been.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { marginsAround, watchPlace } from '../src/watch-place.ts';

type Entry = { intersectionRatio: number; boundingClientRect: { left: number; top: number } };
type Seen = { margin: string; threshold: number; fire: (ratio: number, at?: { left: number; top: number }) => void; off: boolean };
const view = { innerWidth: 402, innerHeight: 874 };

/** A stand-in for the browser's observer: each one made is kept, with its root margins, to be answered by hand. */
function standIn(box: { left: number; top: number; width: number; height: number }) {
  const made: Seen[] = [];
  (globalThis as Record<string, unknown>).IntersectionObserver = class {
    private seen: Seen;
    constructor(callback: (entries: Entry[]) => void, options: { rootMargin: string; threshold: number }) {
      this.seen = { margin: options.rootMargin, threshold: options.threshold, off: false,
        fire: (ratio, at = box) => callback([{ intersectionRatio: ratio, boundingClientRect: at }]) };
      made.push(this.seen);
    }
    observe() {}
    disconnect() { this.seen.off = true; }
  };
  const thing = { getBoundingClientRect: () => ({ ...box }) } as unknown as Element;
  return { made, thing };
}

test('the window is cut down to the thing\'s own box', () => {
  assert.equal(marginsAround({ left: 350, top: 359.6, width: 26, height: 24 }, view), '-359px -26px -490px -350px');
});

test('nothing runs while it stays; when it leaves its box the place is taken again, and its new box is watched', () => {
  const box = { left: 350, top: 359, width: 26, height: 24 };
  const { made, thing } = standIn(box);
  let moves = 0;
  const stop = watchPlace(thing, () => { moves += 1; }, view);
  assert.equal(made.length, 1);
  assert.equal(made[0]!.margin, '-359px -26px -491px -350px');
  made[0]!.fire(1); // the first answer: it is whole in its box
  assert.equal(moves, 0);
  box.top = 659; // the keyboard went, and the chat came down with the card
  made[0]!.fire(0.2);
  assert.equal(moves, 1, 'the popover measures again');
  assert.equal(made.length, 2);
  assert.ok(made[0]!.off);
  assert.equal(made[1]!.margin, '-659px -26px -191px -350px', 'its new box is the one watched');
  made[1]!.fire(1);
  box.top = 660; // carried on, a pixel at a time
  made[1]!.fire(0.96);
  assert.equal(moves, 2);
  stop();
  assert.ok(made.every((seen) => seen.off), 'closed: nothing is watched');
});

test('a thing cut by the window\'s edge is watched at what shows of it; a first answer that comes too late still counts', () => {
  const box = { left: 390, top: 100, width: 26, height: 24 };
  const { made, thing } = standIn(box);
  let moves = 0;
  const stop = watchPlace(thing, () => { moves += 1; }, view);
  made[0]!.fire(0.46); // half of it is past the window's edge
  assert.equal(moves, 0);
  assert.equal(made.length, 2);
  assert.equal(made[1]!.threshold, 0.46);
  made[1]!.fire(0.46);
  assert.equal(moves, 0);
  made[1]!.fire(0.3);
  assert.equal(moves, 1);
  // under load: the first answer says "whole", from a box it has already left
  made.at(-1)!.fire(0.46, { left: 390, top: 300 });
  assert.equal(moves, 2);
  stop();
});

test('the shared popover stays with its trigger this way, and lets go when it closes', () => {
  const popover = readFileSync(new URL('../src/orca/components/native-chat/NativeChatPopover.tsx', import.meta.url), 'utf8');
  assert.match(popover, /const unwatch = watchPlace\(button, update\);/);
  assert.match(popover, /return \(\) => \{\s*unwatch\(\);/);
});
