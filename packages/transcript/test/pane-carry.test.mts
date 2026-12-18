// The Mac's arrangement of panes carries over to a paired iPad, one way (split-carry.ts, engine/fire_engine/pane_layout.py):
//   - the Mac changed since the iPad last took it (another stamp) -> the iPad takes the Mac's groups, splits and tab order;
//   - the Mac unchanged (the same stamp) -> the iPad keeps its own arrangement, rearranged on the iPad or not;
//   - the Mac's own window never takes anything (it is the one that sends).
//   tsx --test packages/transcript/test/pane-carry.test.mts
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
const ipad = new Memory();
(globalThis as Record<string, unknown>).window = { localStorage: ipad };

const layout = (tabs: string[], active = tabs[0]) => JSON.stringify({
  groups: { g1: { id: 'g1', activeTabId: active, tabOrder: tabs, recentTabIds: tabs } },
  layout: { type: 'leaf', groupId: 'g1' }, focusedGroupId: 'g1',
});
// The iPad's own start: every chat in one long row.
ipad.setItem('fire.split-layout', layout(['a1', 'a2', 'a3', 'a4', 'a5']));
ipad.setItem('fire.theme', 'kept');

const { useSplitStore } = await import('../src/orca/store/split-store.ts');
const { carryMacPanes, paneKeys, takesMac, TAKEN_KEY } = await import('../src/orca/store/split-carry.ts');

const tabsShown = () => Object.values(useSplitStore.getState().groups).flatMap((g) => g.tabOrder);
// The Mac's arrangement: two panes side by side, each with its own tabs in its own order.
const macSplit = JSON.stringify({
  groups: {
    left: { id: 'left', activeTabId: 'a3', tabOrder: ['a3', 'a1'], recentTabIds: ['a3', 'a1'] },
    right: { id: 'right', activeTabId: 'a5', tabOrder: ['a5', 'a2', 'a4'], recentTabIds: ['a5', 'a2', 'a4'] },
  },
  layout: { type: 'split', direction: 'horizontal', ratio: 0.4, first: { type: 'leaf', groupId: 'left' }, second: { type: 'leaf', groupId: 'right' } },
  focusedGroupId: 'right',
});

test('the rule: a device takes the Mac only when the Mac changed since it last took it', () => {
  const keys = { 'fire.split-layout': macSplit };
  assert.equal(takesMac({ mac: false, stamp: 's1', keys }, null), true, 'never taken: take');
  assert.equal(takesMac({ mac: false, stamp: 's2', keys }, 's1'), true, 'the Mac changed: take');
  assert.equal(takesMac({ mac: false, stamp: 's1', keys }, 's1'), false, 'the Mac unchanged: keep this device\'s own');
  assert.equal(takesMac({ mac: true, stamp: 's2', keys }, 's1'), false, 'the Mac\'s own window never takes');
  assert.equal(takesMac({ mac: false, stamp: null, keys: {} }, null), false, 'the Mac kept nothing yet: keep');
});

test('the Mac changed: the iPad takes its groups, splits and tab order', () => {
  assert.deepEqual(tabsShown(), ['a1', 'a2', 'a3', 'a4', 'a5'], 'the iPad starts with its own row');
  const took = carryMacPanes({ mac: false, stamp: 's1', keys: { 'fire.split-layout': macSplit } }, ipad);
  assert.equal(took, true);
  const state = useSplitStore.getState();
  assert.equal(state.layout.type, 'split');
  assert.deepEqual(state.groups.left?.tabOrder, ['a3', 'a1']);
  assert.deepEqual(state.groups.right?.tabOrder, ['a5', 'a2', 'a4']);
  assert.equal(state.focusedGroupId, 'right');
  assert.equal(ipad.getItem(TAKEN_KEY), 's1');
  assert.equal(ipad.getItem('fire.theme'), 'kept', 'nothing but the panes changes');
});

test('the Mac unchanged: the iPad keeps what it rearranged since', () => {
  // The user reorganises on the iPad: one pane again, its own order.
  useSplitStore.setState(JSON.parse(layout(['a4', 'a3', 'a2', 'a1', 'a5'], 'a4')));
  const mine = paneKeys(ipad)['fire.split-layout'];
  assert.match(mine, /"a4","a3","a2","a1","a5"/, 'the iPad keeps its arrangement as it changes');
  const took = carryMacPanes({ mac: false, stamp: 's1', keys: { 'fire.split-layout': macSplit } }, ipad);
  assert.equal(took, false);
  assert.deepEqual(tabsShown(), ['a4', 'a3', 'a2', 'a1', 'a5']);
  assert.equal(ipad.getItem('fire.split-layout'), mine);
});

test('the Mac changed again: the iPad takes it again', () => {
  const macRow = layout(['a2', 'a1'], 'a2');
  const took = carryMacPanes({ mac: false, stamp: 's2', keys: { 'fire.split-layout': macRow } }, ipad);
  assert.equal(took, true);
  assert.deepEqual(tabsShown(), ['a2', 'a1']);
  assert.equal(ipad.getItem(TAKEN_KEY), 's2');
});
