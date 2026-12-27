import assert from 'node:assert/strict';
import test from 'node:test';
import { nearestClear, type Box } from '../src/label-place.ts';

const home: Box = { left: 1257, top: 48, right: 1424, bottom: 80 }; // a 1440 px window's top right
const room: Box = { left: 4, top: 4, right: 1436, bottom: 412 };
const meets = (a: Box, b: Box) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
const place = (...taken: Box[]) => nearestClear(home, room, (at) => taken.find((box) => meets(box, at)) ?? null);

test('nothing under it: it stays at the top right', () => {
  assert.equal(place(), home);
  assert.equal(place({ left: 1300, top: 81, right: 1400, bottom: 100 }), home, 'a button beside it is not under it');
});

test('a strip’s icon: it steps left, just clear of it', () => {
  const at = place({ left: 1401, top: 8, right: 1433, bottom: 40 }, { left: 1401, top: 44, right: 1433, bottom: 76 }, { left: 1401, top: 80, right: 1433, bottom: 112 });
  assert.deepEqual([at.right, at.top], [1397, 48]);
});

test('a field across a panel: it goes the short way, under it', () => {
  const at = place({ left: 1100, top: 46, right: 1380, bottom: 78 });
  assert.deepEqual([at.left, at.top], [1257, 82]);
});

test('one button after another: it goes past them all', () => {
  const at = place({ left: 1380, top: 0, right: 1440, bottom: 412 }, { left: 1000, top: 0, right: 1300, bottom: 412 });
  assert.equal(at.right, 996);
});

test('no clear spot: it stays where it was', () => {
  assert.equal(place({ left: 0, top: 0, right: 1440, bottom: 900 }), home);
});
