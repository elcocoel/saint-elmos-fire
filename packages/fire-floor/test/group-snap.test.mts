// The window's row of groups at rest starts on a whole group (group-snap.ts, window-group-frame.css): its furthest
// place is a group's start (the end room), and a group brought into view lands whole on a group's start.
//   tsx --test packages/fire-floor/test/group-snap.test.mts
import test from 'node:test';
import assert from 'node:assert/strict';
import { endRoom } from '../src/group-snap.ts';
import { snapReveal } from '@elmo/transcript/orca/components/tab-bar/tab-strip-reveal.ts';

// The iPad 11-inch in portrait: 738px for groups of 320, 320, 320 and a bot's 540 (its chat and its page).
const STARTS = [0, 320, 640, 960];
const CONTENT = 1500;
const WIDTH = 738;

/** The place a row that snaps to these starts rests at, sent to `x` (the nearest start it can reach). */
const rest = (starts: number[], furthest: number, x: number) =>
  starts.map((s) => Math.min(s, furthest)).reduce((a, b) => (Math.abs(b - x) < Math.abs(a - x) ? b : a));

test('the row ends with the room that makes its furthest place a group\'s start', () => {
  const room = endRoom(STARTS, CONTENT, WIDTH);
  assert.equal(room, 960 - (CONTENT - WIDTH), 'the bot group starts the furthest place');
  const furthest = CONTENT + room - WIDTH;
  assert.ok(STARTS.includes(furthest));
  for (let x = 0; x <= furthest; x += 7) assert.ok(STARTS.includes(rest(STARTS, furthest, x)), `sent to ${x}: rests on a start`);
});

test('no room while the groups fit, and none when the furthest place is already a start', () => {
  assert.equal(endRoom(STARTS, 700, WIDTH), 0);
  assert.equal(endRoom([0, 320, 640], 960 + 320, 960), 0);
});

test('a focused group comes into view whole, on a group\'s start', () => {
  const furthest = CONTENT + endRoom(STARTS, CONTENT, WIDTH) - WIDTH;
  // The bot group (960–1500) from the start: the first start from which its end shows.
  assert.equal(snapReveal(STARTS, 0, WIDTH, furthest, 960, 1500), 960);
  // The second group from the far end: its own start.
  assert.equal(snapReveal(STARTS, 960, WIDTH, furthest, 320, 640), 320);
  // A group already whole in view: nothing moves.
  assert.equal(snapReveal(STARTS, 320, WIDTH, furthest, 640, 960), 320);
  // The third group past the end of the view at 0: the first start that shows its end (320), not its own start.
  assert.equal(snapReveal(STARTS, 0, WIDTH, furthest, 640, 960), 320);
});
