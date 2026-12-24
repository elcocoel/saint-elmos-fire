// What a page that keeps its panes with the engine sends (pane-carry.ts): the panes once they are still, or at once as
// the app is left; and that the user uses it: a person's press or key, never an agent's, a modifier alone or the app
// merely open. A paired iPhone's page (`keeps` false) sends nothing.
//   tsx --test packages/fire-floor/test/pane-keep.test.mts
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';

class Memory implements Storage {
  map = new Map<string, string>();
  get length() { return this.map.size; }
  clear() { this.map.clear(); }
  getItem(key: string) { return this.map.get(key) ?? null; }
  key(i: number) { return [...this.map.keys()][i] ?? null; }
  removeItem(key: string) { this.map.delete(key); }
  setItem(key: string, value: string) { this.map.set(key, String(value)); }
}
type Listener = (event: object) => void;
const heard = new Map<string, Listener[]>();
const addEventListener = (name: string, listener: Listener) => { heard.set(name, [...(heard.get(name) ?? []), listener]); };
const doc = { visibilityState: 'visible', addEventListener };
const world = globalThis as Record<string, unknown>;
world.window = { localStorage: new Memory(), addEventListener };
world.document = doc;
const sent: string[] = [];
world.fetch = async (url: string, options: { method: string; body?: string }) => {
  sent.push(`${options.method} ${url.split('/').pop()}${options.body ? ` used=${JSON.parse(options.body).used}` : ''}`);
  return { ok: true };
};
mock.timers.enable({ apis: ['setTimeout'] });

const { carryPanes, SEND_AFTER_MS, USED_EVERY_MS } = await import('../src/pane-carry.ts');
const { useSplitStore } = await import('../../transcript/src/orca/store/split-store.ts');
const fire = (name: string, event: object = {}) => { for (const listener of heard.get(name) ?? []) listener(event); };
const taken = () => sent.splice(0);
const answer = (keeps: boolean) => async () => ({ mac: false, keeps, stamp: null, keys: {} });
const wait = () => new Promise<void>(() => {});
const press = { isTrusted: true };

test('an iPhone\'s page sends nothing', async () => {
  await carryPanes(1, { read: answer(false), wait });
  fire('pointerup', press);
  useSplitStore.getState().openChat('p1');
  mock.timers.tick(SEND_AFTER_MS + USED_EVERY_MS);
  assert.deepEqual(taken(), []);
});

test('an iPad\'s sends its panes, and the user\'s presses and keys alone as use', async () => {
  await carryPanes(1, { read: answer(true), wait });
  mock.timers.tick(SEND_AFTER_MS);
  assert.deepEqual(taken(), ['PUT layout used=false'], 'open, untouched');
  fire('pointerup', { isTrusted: false });
  fire('keydown', { isTrusted: true, key: 'Meta' });
  useSplitStore.getState().openChat('i1');
  mock.timers.tick(SEND_AFTER_MS);
  assert.deepEqual(taken(), ['PUT layout used=false'], 'an agent\'s press, and a key on the way to another app');
  fire('pointerup', press);
  assert.deepEqual(taken(), ['POST used'], 'at once');
  useSplitStore.getState().openChat('i2');
  mock.timers.tick(SEND_AFTER_MS);
  assert.deepEqual(taken(), ['PUT layout used=true']);
  for (const key of 'abc') fire('keydown', { isTrusted: true, key });
  assert.deepEqual(taken(), []);
  mock.timers.tick(USED_EVERY_MS);
  assert.deepEqual(taken(), ['POST used'], 'a run of keys: once a while');
  mock.timers.tick(USED_EVERY_MS * 3);
  assert.deepEqual(taken(), [], 'and nothing more once they stop');
});

test('the app left before the pause ends: what waits goes at once', () => {
  fire('pointerup', press);
  fire('pointerup', press);
  useSplitStore.getState().openChat('i3');
  taken();
  doc.visibilityState = 'hidden';
  fire('visibilitychange');
  assert.deepEqual(taken(), ['POST used', 'PUT layout used=true']);
  mock.timers.tick(60_000);
  assert.deepEqual(taken(), []);
});
