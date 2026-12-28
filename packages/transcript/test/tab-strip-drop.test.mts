// A chat dropped on a pane's tab strip goes where Orca's insertion bar shows: beside the tab under the pointer, on the
// side of its midpoint, or after the last tab over the strip's empty space; a reorder in the same pane, a move into
// another, and the same from the side panel's rows (tab-group-panel-split-target.ts, split-model.ts, tab-insertion.ts).
import test from 'node:test';
import assert from 'node:assert/strict';

const scope = globalThis as Record<string, unknown>;
scope.DOMRect ??= class {
  constructor(public x = 0, public y = 0, public width = 0, public height = 0) {}
  get left() { return this.x; } get top() { return this.y; }
  get right() { return this.x + this.width; } get bottom() { return this.y + this.height; }
};

const { dropTab, openChat, EMPTY_SPLIT } = await import('../src/orca/store/split-model.ts');
const { resolveDropTarget } = await import('../src/orca/components/tab-group/tab-group-panel-split-target.ts');
const { resolveTabIndicatorEdges } = await import('../src/orca/components/tab-group/tab-insertion.ts');
import type { TabDragItemData } from '../src/orca/components/tab-group/tab-drag-data.ts';

const drag = (id: string, groupId: string | null = null): TabDragItemData => ({ kind: 'tab', groupId, unifiedTabId: id, label: id });
const rect = (left: number, top: number, width: number, height: number) => new (scope.DOMRect as typeof DOMRect)(left, top, width, height);

function twoPanes() {
  let s = openChat(EMPTY_SPLIT, 'a');
  const g1 = s.focusedGroupId!;
  s = openChat(s, 'b');
  s = openChat(s, 'c');
  s = dropTab(s, drag('d'), { groupId: g1, zone: 'right' });
  const g2 = s.focusedGroupId!;
  return { s, g1, g2 };
}

test('a drop on the strip goes beside the tab its bar named', () => {
  const { s, g1 } = twoPanes();
  assert.deepEqual(s.groups[g1]!.tabOrder, ['a', 'b', 'c']);
  const left = dropTab(s, drag('c', g1), { groupId: g1, zone: 'center', insert: { tabId: 'a', side: 'left' } });
  assert.deepEqual(left.groups[g1]!.tabOrder, ['c', 'a', 'b'], 'a reorder in the same pane');
  const right = dropTab(s, drag('a', g1), { groupId: g1, zone: 'center', insert: { tabId: 'b', side: 'right' } });
  assert.deepEqual(right.groups[g1]!.tabOrder, ['b', 'a', 'c']);
  // Orca's reorder changes the order only: a drag never activates the tab it lifts and its end restores the activation it
  // found (tab-strip-activation.ts; tab-drag-drop-commit.ts:132-150, finishDrag(true)).
  assert.equal(right.groups[g1]!.activeTabId, s.groups[g1]!.activeTabId, 'the shown tab stays');
  assert.equal(right.focusedGroupId, s.focusedGroupId, 'and so does the focused pane');
});

test('a chat from another pane or from the side panel joins the group at the spot', () => {
  const { s, g1, g2 } = twoPanes();
  const moved = dropTab(s, drag('d', g2), { groupId: g1, zone: 'center', insert: { tabId: 'b', side: 'left' } });
  assert.deepEqual(moved.groups[g1]!.tabOrder, ['a', 'd', 'b', 'c']);
  assert.equal(moved.groups[g2], undefined, 'its emptied pane closes');
  const fromRail = dropTab(s, drag('e'), { groupId: g2, zone: 'center', insert: { tabId: 'd', side: 'left' } });
  assert.deepEqual(fromRail.groups[g2]!.tabOrder, ['e', 'd']);
  const already = dropTab(s, drag('b'), { groupId: g1, zone: 'center', insert: { tabId: 'c', side: 'right' } });
  assert.deepEqual(already.groups[g1]!.tabOrder, ['a', 'c', 'b'], 'a row whose chat is in that pane reorders it');
  assert.equal(dropTab(s, drag('b', g1), { groupId: g1, zone: 'center', insert: { tabId: 'b', side: 'left' } }), s,
    'beside itself: nothing moves');
});

const geometry = (tabIds: string[]) => {
  const entry = { groupId: 'g1', panelRect: rect(0, 0, 600, 400), bodyRect: rect(0, 32, 600, 368), tabIds };
  return { entries: [entry], byGroupId: new Map([['g1', entry]]) };
};
const groups = { g1: { id: 'g1', activeTabId: 'a', tabOrder: ['a', 'b', 'c'], recentTabIds: [] } };

test('over a tab in the strip: its side of the midpoint; never a split, never the pane overlay', () => {
  const overB = { data: drag('b', 'g1'), rect: { left: 150, width: 150 } };
  const left = resolveDropTarget({ activeDrag: drag('x'), geometry: geometry(['a', 'b', 'c']), pointer: { x: 200, y: 16 }, groups, overTab: overB });
  assert.deepEqual([left?.zone, left?.insert], ['center', { tabId: 'b', side: 'left' }]);
  const right = resolveDropTarget({ activeDrag: drag('x'), geometry: geometry(['a', 'b', 'c']), pointer: { x: 290, y: 16 }, groups, overTab: overB });
  assert.deepEqual(right?.insert, { tabId: 'b', side: 'right' });
  const edge = resolveDropTarget({ activeDrag: drag('x'), geometry: geometry(['a', 'b', 'c']), pointer: { x: 5, y: 16 }, groups, overTab: null });
  assert.deepEqual([edge?.zone, edge?.insert], ['center', { tabId: 'c', side: 'right' }], 'the strip\'s empty space: after the last tab');
  const self = resolveDropTarget({ activeDrag: drag('b', 'g1'), geometry: geometry(['a', 'b', 'c']), pointer: { x: 200, y: 16 }, groups, overTab: overB });
  assert.equal(self, null);
  const body = resolveDropTarget({ activeDrag: drag('x'), geometry: geometry(['a', 'b', 'c']), pointer: { x: 300, y: 200 }, groups });
  assert.deepEqual([body?.zone, body?.insert], ['center', undefined], 'the body still merges');
});

test('the bar sits on the next tab\'s left edge, or the last tab\'s right edge', () => {
  assert.deepEqual(resolveTabIndicatorEdges(['a', 'b', 'c'], { tabId: 'a', side: 'right' }), [{ visibleTabId: 'b', side: 'left' }]);
  assert.deepEqual(resolveTabIndicatorEdges(['a', 'b', 'c'], { tabId: 'c', side: 'right' }), [{ visibleTabId: 'c', side: 'right' }]);
});

test('a phone shows one pane: a drop at its edge joins that pane, where a wide window splits', () => {
  const at = (onePane?: boolean) => resolveDropTarget({
    activeDrag: drag('x'), geometry: geometry(['a', 'b', 'c']), pointer: { x: 596, y: 200 }, groups, onePane,
  })?.zone;
  assert.equal(at(), 'right');
  assert.equal(at(true), 'center');
});
