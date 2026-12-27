// Whether the on-screen keyboard is up, from what the page sees (keyboard.ts): a field with focus on a touch screen and
// a page that lost a keyboard's height. The dock makes room only then (composer-fit.css, html[data-keyboard]).
import assert from 'node:assert/strict';
import test from 'node:test';

import { watchKeyboard, type KeyboardWatch, type PageNow } from '../src/keyboard.ts';

function walk(steps: Array<Partial<PageNow>>, start: PageNow = { touch: true, typing: false, width: 980, height: 720 }): boolean[] {
  let watch: KeyboardWatch | null = null;
  let now = start;
  return steps.map((step) => { now = { ...now, ...step }; watch = watchKeyboard(watch, now); return watch.up; });
}

test('the keyboard comes up after the field takes focus and goes down with it', () => {
  assert.deepEqual(walk([{}, { typing: true }, { height: 420 }, { typing: false }, { height: 720 }]), [false, false, true, false, false]);
});

test('a field that lets go: the keyboard is up until the page has its height back, so nothing moves under the finger that took the cursor away', () => {
  // The tap on a button with the keyboard up: its press takes the cursor from the field, its click comes a moment later.
  assert.deepEqual(walk([{}, { typing: true }, { height: 420 }, { typing: false, leaving: true }, { height: 720 }]),
    [false, false, true, true, false]);
  assert.deepEqual(walk([{}, { typing: true }, { height: 420 }, { typing: false, leaving: true }, { leaving: false }]),
    [false, false, true, true, false], 'a page that stays short: the wait ends it');
  assert.deepEqual(walk([{}, { typing: true }, { height: 420 }, { typing: false, leaving: true }, { width: 720, height: 600 }]),
    [false, false, true, true, false], 'a rotation meanwhile ends it too');
  assert.deepEqual(walk([{}, { typing: true }, { height: 660 }, { typing: false, leaving: true }]),
    [false, false, false, false], 'no keyboard was up: none is leaving');
  assert.deepEqual(walk([{}, { typing: true }, { height: 420 }, { typing: false, leaving: true }, { typing: true, leaving: false }, { typing: false }]),
    [false, false, true, true, true, false], 'the next field keeps it up as before');
});

test('a hardware keyboard leaves only its shortcut bar: not the keyboard', () => {
  assert.deepEqual(walk([{}, { typing: true }, { height: 660 }]), [false, false, false]);
});

test('focus moving from one field to the next keeps the keyboard up', () => {
  assert.deepEqual(walk([{}, { typing: true }, { height: 420 }, { typing: true }, { height: 420 }]), [false, false, true, true, true]);
});

test('a window made shorter with nothing focused is not the keyboard, nor is focus in it afterwards', () => {
  assert.deepEqual(walk([{}, { height: 400 }, { typing: true }]), [false, false, false]);
});

test('a rotation with the keyboard up keeps it up until the field lets go', () => {
  assert.deepEqual(walk([{}, { typing: true }, { height: 420 }, { width: 720, height: 600 }, { height: 560 }, { typing: false }]),
    [false, false, true, true, true, false]);
});

test('a Mac never has the on-screen keyboard', () => {
  assert.deepEqual(walk([{}, { typing: true }, { height: 300 }], { touch: false, typing: false, width: 1440, height: 900 }), [false, false, false]);
});
