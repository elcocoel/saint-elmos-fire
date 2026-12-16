// "Load earlier" threw the reader to the oldest row just loaded (the view stayed at 0 while the older
// page landed above). The pane now moves the scroll down by exactly the height the older rows added, as Orca's
// transcript keeps position; this checks that arithmetic.
import assert from 'node:assert/strict';
import test from 'node:test';

import { keptScrollTop } from '../src/keep-place.ts';

test('the older page lands above and the row being read stays where it was', () => {
  // Measured on 8870: 2,488 px tall at scroll 0, then 12,450 px after the older page.
  assert.equal(keptScrollTop({ height: 2488, top: 0 }, 12450), 12450 - 2488);
  assert.equal(keptScrollTop({ height: 2488, top: 40 }, 12450), 40 + 12450 - 2488);
});

test('nothing added, nothing moves; it never scrolls up', () => {
  assert.equal(keptScrollTop({ height: 2488, top: 0 }, 2488), 0);
  assert.equal(keptScrollTop({ height: 2488, top: 300 }, 2400), 300);
});

test('the cut turn is the top one only, and only while its turn item is older than the window', async () => {
  const { cutTurnIds } = await import('../src/keep-place.ts');
  const items = [{ itemId: 'a1', turnItemId: 'T1' }, { itemId: 'u2', turnItemId: 'T2' }, { itemId: 'a3', turnItemId: 'T3' }];
  const rows = [{ id: 'a1', turnId: 'T1' }, { id: 'u2', turnId: 'T2' }, { id: 'a3' }];
  assert.deepEqual(cutTurnIds(rows, items), ['T1'], 'T1 starts above the window; T3 (no turn item either) is not the cut');
  assert.deepEqual(cutTurnIds(rows, [...items, { itemId: 'T1', turnItemId: null }]), [], 'the top turn is held whole');
  assert.deepEqual(cutTurnIds([{ id: 'x' }], []), [], 'no turn known');
});
