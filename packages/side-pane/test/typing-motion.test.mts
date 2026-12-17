// Where the chat's scroll goes when the phone's keyboard gives or takes room (typing-motion.ts): at its newest words it
// keeps its distance to the foot; scrolled up it keeps its place. `most` is the furthest the new layout scrolls.
import assert from 'node:assert/strict';
import test from 'node:test';

import { keptPlace } from '../src/typing-motion.ts';

test('a chat at its newest words keeps them by the message box', () => {
  assert.equal(keptPlace({ top: 900, fromFoot: 0 }, 1074), 1074);
  assert.equal(keptPlace({ top: 1074, fromFoot: 20 }, 920), 900);
});

test('a chat scrolled up keeps its place', () => {
  assert.equal(keptPlace({ top: 400, fromFoot: 500 }, 1074), 400);
  assert.equal(keptPlace({ top: 400, fromFoot: 500 }, 726), 400);
});

test('a place the new layout no longer reaches is its foot', () => {
  assert.equal(keptPlace({ top: 400, fromFoot: 100 }, 326), 326);
  assert.equal(keptPlace({ top: 30, fromFoot: 0 }, 0), 0);
});
