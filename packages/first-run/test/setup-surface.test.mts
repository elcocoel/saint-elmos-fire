// fire tests: setup's panel is sized by the person (SetupSurface.tsx). The pixels, the handles and the keys are
// apps/fire/tests/e2e/plain_setup_e2e.mjs's; here, what a step on an edge asks for and what is kept.
import assert from 'node:assert/strict';
import test from 'node:test';

const store = new Map<string, string>();
(globalThis as Record<string, unknown>).window = { localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); } } };
const { grown, readSize } = await import('../src/SetupSurface.tsx');

test('an edge moves its own side, twice as far, as the panel stays centred', () => {
  const size = { width: 1000, height: 600 };
  assert.deepEqual(grown(size, size, 'east', { x: 10, y: 5 }), { width: 1020, height: 600 });
  assert.deepEqual(grown(size, size, 'west', { x: 10, y: 5 }), { width: 980, height: 600 });
  assert.deepEqual(grown(size, size, 'south-east', { x: 10, y: 5 }), { width: 1020, height: 610 });
  assert.deepEqual(grown(size, size, 'north', { x: 10, y: -5 }), { width: 1000, height: 610 });
});

test('a side the window cuts short keeps the person’s size when the other is moved', () => {
  assert.deepEqual(grown({ width: 1400, height: 900 }, { width: 800, height: 500 }, 'south', { x: 0, y: 10 }), { width: 1400, height: 520 });
});

test('the kept size is read back, and anything else is no size', () => {
  assert.equal(readSize(), null);
  store.set('fire.setup.size', '{"width":700,"height":500}');
  assert.deepEqual(readSize(), { width: 700, height: 500 });
  for (const bad of ['nonsense', '{"width":"700"}', 'null', '[]']) { store.set('fire.setup.size', bad); assert.equal(readSize(), null); }
});
