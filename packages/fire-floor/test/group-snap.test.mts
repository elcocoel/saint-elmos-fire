// The window's row of groups when it scrolls sideways (group-snap.ts, window-group-frame.css): a group brought into view
// lands whole on a group's start, or at the row's end, which is where its groups end. No group grows past its own
// width to fill the window, so a group opened beside the others never hides them.
//   tsx --test packages/fire-floor/test/group-snap.test.mts
import test from 'node:test';
import assert from 'node:assert/strict';
import { snapReveal } from '@elmo/transcript/orca/components/tab-bar/tab-strip-reveal.ts';

// The iPad 11-inch in portrait: 738px for groups of 320, 320, 320 and a bot's 540 (its chat and its page).
const STARTS = [0, 320, 640, 960];
const CONTENT = 1500;
const WIDTH = 738;
const FURTHEST = CONTENT - WIDTH;

test('a focused group comes into view whole, on a group\'s start or the row\'s end', () => {
  // The bot group (960–1500) from the start: the row's end, where it ends.
  assert.equal(snapReveal(STARTS, 0, WIDTH, FURTHEST, 960, 1500), FURTHEST);
  // The second group from the far end: its own start.
  assert.equal(snapReveal(STARTS, FURTHEST, WIDTH, FURTHEST, 320, 640), 320);
  // A group already whole in view: nothing moves.
  assert.equal(snapReveal(STARTS, 320, WIDTH, FURTHEST, 640, 960), 320);
  // The third group past the end of the view at 0: the first start that shows its end (320), not its own start.
  assert.equal(snapReveal(STARTS, 0, WIDTH, FURTHEST, 640, 960), 320);
});

test('a group opened beside a wide one shows beside it, the wide one still on screen', () => {
  // A Mac window's 1080px for groups: a bot's group of two chats and its page (866), and a workspace opened beside (320).
  const starts = [0, 866];
  const width = 1080;
  const furthest = 866 + 320 - width;
  const at = snapReveal(starts, 0, width, furthest, 866, 1186);
  assert.equal(at, furthest, 'the row moves only as far as its groups go');
  assert.ok(866 - at >= width / 2, 'most of the bot group stays in view');
});
