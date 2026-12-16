// One workspace's tabs changed by Orca's own tab actions (src/tabs.ts over the lifted slice code). The cases follow Orca's
// own tests of the same actions (tabs-drop-actions.test.ts) and the close rules of tabs-close-actions.ts:125-189.
import assert from 'node:assert/strict'
import test from 'node:test'
import { closeTab, commitDrop, dropTab, moveTab, type WorkspaceTabs } from '../src/tabs.ts'
import * as generated from '../src/generated/tabs.js'

const leaf = (groupId: string) => ({ type: 'leaf' as const, groupId })
const group = (id: string, tabOrder: string[], activeTabId: string | null = tabOrder[0] ?? null, recentTabIds?: string[]) =>
  ({ id, tabOrder, activeTabId, ...(recentTabIds ? { recentTabIds } : {}) })

// Orca's fixture: g1 | (g2 / g3), each with one tab.
const three: WorkspaceTabs = {
  groups: [group('g1', ['t1']), group('g2', ['t2']), group('g3', ['t3'])],
  layout: { type: 'split', direction: 'horizontal', first: leaf('g1'),
    second: { type: 'split', direction: 'vertical', first: leaf('g2'), second: leaf('g3') } },
  activeGroupId: 'g1',
}

test("dropping a group's only tab onto a group that is not its sibling empties it, and the target takes focus", () => {
  const next = dropTab(three, 't1', { groupId: 'g3' })!
  assert.deepEqual(next.groups.map((g) => g.id), ['g2', 'g3'])
  assert.deepEqual(next.groups.find((g) => g.id === 'g3')!.tabOrder, ['t3', 't1'])
  assert.equal(next.groups.find((g) => g.id === 'g3')!.activeTabId, 't1')
  assert.equal(next.activeGroupId, 'g3')
  assert.deepEqual(next.layout, { type: 'split', direction: 'vertical', first: leaf('g2'), second: leaf('g3') })
})

test("dropping a group's only tab onto a new split makes a new group there (Orca's shipped rule, not the main-process one that keeps the group)", () => {
  const next = dropTab(three, 't1', { groupId: 'g3', splitDirection: 'right' })!
  const made = next.groups.find((g) => g.tabOrder.includes('t1'))!
  assert.notEqual(made.id, 'g1')
  assert.ok(!next.groups.some((g) => g.id === 'g1'))
  assert.equal(next.activeGroupId, made.id)
  assert.equal(made.activeTabId, 't1')
})

test('a split drop from a group of two leaves the source with its last used tab and focuses the new group', () => {
  const two: WorkspaceTabs = { groups: [group('a', ['x', 'y', 'z'], 'y', ['x', 'z', 'y'])], layout: leaf('a'), activeGroupId: 'a' }
  const next = dropTab(two, 'y', { groupId: 'a', splitDirection: 'down' })!
  const source = next.groups.find((g) => g.id === 'a')!
  assert.deepEqual(source.tabOrder, ['x', 'z'])
  assert.equal(source.activeTabId, 'z', 'the most recently used tab before it')
  const made = next.groups.find((g) => g.id !== 'a')!
  assert.deepEqual(next.layout, { type: 'split', direction: 'vertical', first: leaf('a'), second: leaf(made.id), ratio: 0.5 })
  assert.equal(next.activeGroupId, made.id)
})

test('a drop at an index lands there; a drop into its own group without a split changes nothing', () => {
  const two: WorkspaceTabs = { groups: [group('a', ['x', 'y']), group('b', ['p', 'q'])],
    layout: { type: 'split', direction: 'horizontal', first: leaf('a'), second: leaf('b') }, activeGroupId: 'a' }
  assert.deepEqual(dropTab(two, 'x', { groupId: 'b', index: 1 })!.groups.find((g) => g.id === 'b')!.tabOrder, ['p', 'x', 'q'])
  assert.equal(dropTab(two, 'x', { groupId: 'a' }), null)
})

test("a group's last tab dropped on its own edge is no change (Orca's pane-column no-op)", () => {
  const two: WorkspaceTabs = { groups: [group('a', ['x']), group('b', ['p'])],
    layout: { type: 'split', direction: 'horizontal', first: leaf('a'), second: leaf('b') }, activeGroupId: 'a' }
  assert.equal(dropTab(two, 'x', { groupId: 'a', splitDirection: 'left' }), null)
})

test('a move without activate keeps the active group and the target active tab', () => {
  const two: WorkspaceTabs = { groups: [group('a', ['x', 'y']), group('b', ['p'])],
    layout: { type: 'split', direction: 'horizontal', first: leaf('a'), second: leaf('b') }, activeGroupId: 'a' }
  const next = moveTab(two, 'x', 'b')!
  assert.equal(next.activeGroupId, 'a')
  assert.equal(next.groups.find((g) => g.id === 'b')!.activeTabId, 'p')
  assert.equal(next.groups.find((g) => g.id === 'a')!.activeTabId, 'y')
})

test('close: the last used tab, else the right-hand neighbour', () => {
  const ws = (recent?: string[]): WorkspaceTabs => ({ groups: [group('a', ['x', 'y', 'z'], 'y', recent)], layout: leaf('a'), activeGroupId: 'a' })
  assert.equal(closeTab(ws(['z', 'x', 'y']), 'y')!.groups[0]!.activeTabId, 'x')
  assert.equal(closeTab(ws(), 'y')!.groups[0]!.activeTabId, 'z')
})

test("close: a workspace's only group stays when its last tab closes; another group's goes, and focus moves to its successor", () => {
  const one: WorkspaceTabs = { groups: [group('a', ['x'])], layout: leaf('a'), activeGroupId: 'a' }
  assert.deepEqual(closeTab(one, 'x'), { groups: [group('a', [], null, [])], layout: leaf('a'), activeGroupId: 'a' })
  const next = closeTab(three, 't1')!
  assert.deepEqual(next.groups.map((g) => g.id), ['g2', 'g3'])
  assert.equal(next.activeGroupId, 'g2')
  assert.equal(closeTab(three, 'nope'), null)
})

const pair: WorkspaceTabs = { groups: [group('a', ['x', 'y', 'z'], 'x', ['y', 'x']), group('b', ['p', 'q'], 'q')],
  layout: { type: 'split', direction: 'horizontal', first: leaf('a'), second: leaf('b') }, activeGroupId: 'a' }

test("a drag's end: beside a tab of its own group it only reorders; the active tab and group stay (Orca restores them)", () => {
  const next = commitDrop(pair, 'z', { groupId: 'a', zone: 'center', insert: { tabId: 'x', side: 'left' } })!
  assert.deepEqual(next.groups[0], { ...pair.groups[0], tabOrder: ['z', 'x', 'y'] })
  assert.equal(next.activeGroupId, 'a')
  assert.deepEqual(next.groups[1], pair.groups[1])
  assert.equal(commitDrop(pair, 'y', { groupId: 'a', zone: 'center', insert: { tabId: 'x', side: 'right' } }), null, 'already there')
})

test("a drag's end: beside a tab of another group it lands there, active, and that group is active; the source keeps its active tab", () => {
  const next = commitDrop(pair, 'y', { groupId: 'b', zone: 'center', insert: { tabId: 'p', side: 'right' } })!
  assert.deepEqual(next.groups.find((g) => g.id === 'b')!.tabOrder, ['p', 'y', 'q'])
  assert.equal(next.groups.find((g) => g.id === 'b')!.activeTabId, 'y')
  assert.equal(next.groups.find((g) => g.id === 'a')!.activeTabId, 'x')
  assert.equal(next.activeGroupId, 'b')
})

test("a drag's end: another group's body takes it last; its own group's body, or itself, changes nothing", () => {
  assert.deepEqual(commitDrop(pair, 'x', { groupId: 'b', zone: 'center' })!.groups.find((g) => g.id === 'b')!.tabOrder, ['p', 'q', 'x'])
  assert.equal(commitDrop(pair, 'x', { groupId: 'a', zone: 'center' }), null)
  assert.equal(commitDrop(pair, 'x', { groupId: 'a', zone: 'center', insert: { tabId: 'x', side: 'left' } }), null)
})

test("a drag's end on an edge splits there; the active tab it leaves behind is Orca's next (the last used)", () => {
  const next = commitDrop(pair, 'x', { groupId: 'b', zone: 'down' })!
  const made = next.groups.find((g) => g.tabOrder.includes('x'))!
  assert.equal(next.groups.find((g) => g.id === 'a')!.activeTabId, 'y')
  assert.equal(next.activeGroupId, made.id)
  assert.deepEqual(next.layout, { type: 'split', direction: 'horizontal', first: leaf('a'),
    second: { type: 'split', direction: 'vertical', first: leaf('b'), second: leaf(made.id), ratio: 0.5 } })
})

test('the generated module the page loads changes tabs the same as the source', () => {
  for (const [ws, tab, target] of [[three, 't1', { groupId: 'g3' }], [three, 't2', { groupId: 'g1', splitDirection: 'up' as const }]] as const) {
    const a = dropTab(ws, tab, target)!, b = generated.dropTab(ws, tab, target)!
    const shape = (w: WorkspaceTabs) => JSON.stringify(w, (_key, value) => typeof value === 'string' && /^[0-9a-f-]{36}$/.test(value) ? 'new' : value)
    assert.equal(shape(b), shape(a))
  }
  assert.deepEqual(generated.closeTab(three, 't1'), closeTab(three, 't1'))
})
