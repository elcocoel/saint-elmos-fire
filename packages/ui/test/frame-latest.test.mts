// One update per frame from a stream of events.
import assert from 'node:assert/strict';
import test from 'node:test';
import { frameLatest } from '../src/frame-latest.ts';

function clock() {
  const runs = new Map<number, () => void>(); let id = 0;
  return { raf: (run: () => void) => { runs.set(++id, run); return id; }, caf: (n: number) => { runs.delete(n); },
    tick: () => { const all = [...runs.values()]; runs.clear(); for (const run of all) run(); }, pending: () => runs.size };
}

test('many events in a frame apply once, with the latest value', () => {
  const c = clock(); const applied: number[] = [];
  const f = frameLatest<number>((v) => applied.push(v), c.raf, c.caf);
  for (let i = 1; i <= 10; i++) f.push(i);
  assert.equal(c.pending(), 1);
  assert.deepEqual(applied, []);
  c.tick();
  assert.deepEqual(applied, [10]);
  f.push(11); c.tick(); c.tick();
  assert.deepEqual(applied, [10, 11]);
});

test('cancel drops the pending value; flush applies it now', () => {
  const c = clock(); const applied: string[] = [];
  const f = frameLatest<string>((v) => applied.push(v), c.raf, c.caf);
  f.push('stale'); f.cancel(); c.tick();
  assert.deepEqual(applied, []);
  f.push('now'); f.flush();
  assert.deepEqual(applied, ['now']);
  assert.equal(c.pending(), 0);
  c.tick();
  assert.deepEqual(applied, ['now']);
});

test('an open popover renders on a scroll only when its place moved (samePlace)', async () => {
  const { samePlace, popoverPlace } = await import('../src/orca/components/native-chat/NativeChatPopover.tsx');
  const a = popoverPlace({ left: 10, right: 50, top: 300 }, { width: 800, height: 600 }, 'start', 200);
  assert.ok(samePlace(a, popoverPlace({ left: 10, right: 50, top: 300 }, { width: 800, height: 600 }, 'start', 200)));
  assert.ok(!samePlace(a, popoverPlace({ left: 10, right: 50, top: 290 }, { width: 800, height: 600 }, 'start', 200)));
  assert.ok(!samePlace(null, a));
});
