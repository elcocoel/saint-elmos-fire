// Fire on a paired iPad takes the Mac's arrangement on open and on each return to the app (pane-carry.ts), even when
// the engine answers late or not at first: a busy engine, or an iPad back from the background before its tunnel has
// found the Mac again. A take a hold puts off (the microphone open, a message on its way) happens once the hold goes;
// a return with the Mac unchanged keeps the iPad's own panes.
//   tsx --test packages/fire-floor/test/pane-carry.test.mts
import test from 'node:test';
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

type Listener = (event: { persisted?: boolean }) => void;
const listeners = (): Map<string, Listener[]> => new Map();
const on = (map: Map<string, Listener[]>) => (name: string, listener: Listener) => {
  map.set(name, [...(map.get(name) ?? []), listener]);
};
const docListeners = listeners();
const winListeners = listeners();
const ipad = new Memory();
const doc = { visibilityState: 'visible' as 'visible' | 'hidden', addEventListener: on(docListeners) };
(globalThis as Record<string, unknown>).window = { localStorage: ipad, addEventListener: on(winListeners) };
(globalThis as Record<string, unknown>).document = doc;

const layout = (tabs: string[]) => JSON.stringify({
  groups: { g1: { id: 'g1', activeTabId: tabs[0], tabOrder: tabs, recentTabIds: tabs } },
  layout: { type: 'leaf', groupId: 'g1' }, focusedGroupId: 'g1',
});
ipad.setItem('fire.split-layout', layout(['a1', 'a2', 'a3']));

const { useSplitStore } = await import('../../transcript/src/orca/store/split-store.ts');
const { TAKEN_KEY, carryMacPanes, takesMac } = await import('../../transcript/src/orca/store/split-carry.ts');
const { holdPage } = await import('../../ui/src/page-follow.ts');
const { carryPanes, RETRY_MS } = await import('../src/pane-carry.ts');

const tabs = () => Object.values(useSplitStore.getState().groups).flatMap((group) => group.tabOrder);
const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };

const openings: boolean[] = [];
/** The engine, as the page reaches it: `answers` in turn (null: no answer in time), then the last one again. */
function engine(...answers: Array<{ stamp: string; tabs: string[] } | null>) {
  let asked = 0;
  const read = async (_ms: number, opening: boolean) => {
    openings.push(opening);
    const at = answers[Math.min(asked++, answers.length - 1)];
    return at ? { mac: false, stamp: at.stamp, keys: { 'fire.split-layout': layout(at.tabs) } } : null;
  };
  return { read, asked: () => asked, set: (...next: typeof answers) => { answers = next; asked = 0; } };
}
/** The arrangements the engine heard this device takes, and what the panes showed as it heard; `hears`: it answers. */
const told: Array<{ stamp: string; panes: string[] }> = [];
let hears = true;
const tell = async (stamp: string) => { told.push({ stamp, panes: tabs() }); return hears; };
const waits: number[] = [];
const wait = async (ms: number) => { waits.push(ms); };
const fire = (name: string, event = {}) => {
  for (const listener of [...(docListeners.get(name) ?? []), ...(winListeners.get(name) ?? [])]) listener(event);
};
const goAway = () => { doc.visibilityState = 'hidden'; fire('visibilitychange'); };
const comeBack = async () => { doc.visibilityState = 'visible'; fire('visibilitychange'); await flush(); };

const mac = engine(null, { stamp: 's1', tabs: ['m1', 'm2'] });

test('on open, an engine that does not answer at first: the Mac\'s arrangement is still taken once it does', async () => {
  await carryPanes(1_500, { read: mac.read, tell, wait });
  await flush();
  assert.deepEqual(tabs(), ['m1', 'm2']);
  assert.equal(ipad.getItem(TAKEN_KEY), 's1');
  assert.ok(waits.includes(RETRY_MS[0]!), 'it waited, then asked again');
  assert.deepEqual(told, [{ stamp: 's1', panes: ['a1', 'a2', 'a3'] }], 'the engine hears it before the panes change');
});

test('the iPad opens its own chats; back from the background with the Mac unchanged, it keeps them', async () => {
  useSplitStore.getState().openChat('i1');
  useSplitStore.getState().openChat('i2');
  const mine = tabs();
  assert.ok(mine.includes('i1') && mine.includes('i2'));
  goAway();
  mac.set({ stamp: 's1', tabs: ['m1', 'm2'] });
  await comeBack();
  assert.equal(mac.asked(), 1);
  assert.deepEqual(tabs(), mine);
  assert.equal(told.length, 1, 'nothing taken, nothing told: its own closed chats stay too');
});

test('back from the background after the Mac changed, with no answer at first: the Mac\'s new arrangement comes', async () => {
  goAway();
  mac.set(null, null, { stamp: 's2', tabs: ['m3', 'm1'] });
  await comeBack();
  assert.equal(mac.asked(), 3, 'it asked again after no answer');
  assert.deepEqual(tabs(), ['m3', 'm1']);
  assert.equal(ipad.getItem(TAKEN_KEY), 's2');
});

test('back while a message is on its way: the take waits for it to go, and the chat stays meanwhile', async () => {
  useSplitStore.getState().openChat('i3');
  goAway();
  const release = holdPage();
  mac.set({ stamp: 's3', tabs: ['m4'] });
  await comeBack();
  assert.ok(tabs().includes('i3'), 'nothing moves while the page is held');
  release();
  await flush();
  assert.deepEqual(tabs(), ['m4']);
});

test('gone again before the engine answers: nothing is taken behind the user\'s back', async () => {
  goAway();
  mac.set(null, { stamp: 's4', tabs: ['m5'] });
  doc.visibilityState = 'visible';
  fire('visibilitychange');
  goAway();
  await flush();
  assert.deepEqual(tabs(), ['m4']);
  await comeBack();
  assert.deepEqual(tabs(), ['m5']);
});

test('the engine did not hear it: the panes stay, and it asks again', async () => {
  goAway();
  mac.set({ stamp: 's5', tabs: ['m6'] });
  hears = false;
  doc.visibilityState = 'visible';
  fire('visibilitychange');
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  assert.deepEqual(tabs(), ['m5']);
  hears = true;
  await flush();
  assert.deepEqual(tabs(), ['m6']);
  assert.ok(mac.asked() > 1);
});

test('the page says it is opening until it has taken once, and never on a later return', () => {
  assert.deepEqual(openings.slice(0, 2), [true, true]);
  assert.ok(openings.length > 2 && openings.slice(2).every((opening) => !opening));
});

test('an app limited to its own folder: the closed chats are taken, its panes stay', () => {
  const mine = tabs();
  const limited = { mac: false, panes: false, stamp: 's9', keys: {} };
  assert.equal(carryMacPanes(limited, ipad), true);
  assert.deepEqual(tabs(), mine);
  assert.equal(ipad.getItem(TAKEN_KEY), 's9');
  assert.equal(takesMac(limited, 's9'), false);
  assert.equal(takesMac({ mac: false, stamp: 's10', keys: {} }, 's9'), false, 'no panes kept yet: nothing to take');
});
