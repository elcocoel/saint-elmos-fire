// One workspace's tabs, groups and layout, changed by Orca's own tab code: the shipped renderer slice's drop and move
// actions (tabs-drop-actions.ts, tabs-move-actions.ts, carried byte for byte in lift/) run here over a store that holds
// just the slice's fields for one workspace. Fire's panes (packages/transcript/src/orca/store/split-model.ts) hand their
// state in and take Orca's answer back, so a split, a drop and the active tab and group after them are Orca's.
//
// Close is the one change the shipped slice cannot run outside Orca's window (closeUnifiedTab reaches the native chat
// runtime: 3473 files). closeTab below is its state change, line for line from tabs-close-actions.ts:75-187, over the
// same carried helpers it calls (pickNextActiveTab, sanitizeRecentTabIds, collapseWorktreeGroupLayout, dedupeTabOrder).
import type { Tab, TabGroup, TabGroupLayoutNode } from '../lift/src/shared/workspace-layout/tab-groups/tab-types'
import { createTabsDropActions } from '../lift/src/renderer/src/store/slices/tabs/tabs-drop-actions'
import { createTabsMoveActions } from '../lift/src/renderer/src/store/slices/tabs/tabs-move-actions'
import { pickNextActiveTab, sanitizeRecentTabIds } from '../lift/src/renderer/src/store/slices/tabs/tab-selection-history'
import { collapseWorktreeGroupLayout } from '../lift/src/shared/workspace-layout/tab-groups/tab-group-layout-tree'
import { dedupeTabOrder } from '../lift/src/shared/workspace-layout/tab-groups/tab-order'
import { reorderWithinDisplayedOrder, storedIndexForDisplayedDrop } from '../lift/src/renderer/src/components/tab-group/drag/tab-drop-displayed-order'

/** A group as Fire keeps it: Orca's fields, and any of Fire's own (pinned files, a bot's pane) carried through. */
export type WorkspaceGroup = Omit<TabGroup, 'worktreeId'> & Record<string, unknown>

/** One workspace's tabs as Orca's slice holds them: groups in Orca's order, the group layout and the active group. */
export type WorkspaceTabs = {
  groups: readonly WorkspaceGroup[]
  layout: TabGroupLayoutNode | null
  activeGroupId: string | null
}

export type SplitDirection = 'left' | 'right' | 'up' | 'down'

const W = 'workspace'

/** The slice's fields for one workspace; tabs are made from the groups' orders (Orca's actions read their ids and
 *  groups, never their content here). */
function sliceOf(ws: WorkspaceTabs) {
  const tabs: Tab[] = ws.groups.flatMap((group) =>
    group.tabOrder.map((id, sortOrder) => ({
      id, entityId: id, worktreeId: W, groupId: group.id, contentType: 'agent-session' as const,
      label: id, customLabel: null, color: null, sortOrder, createdAt: 0
    })))
  return {
    activeWorktreeId: null,
    unifiedTabsByWorktree: { [W]: tabs },
    groupsByWorktree: { [W]: ws.groups.map((group) => ({ ...group, worktreeId: W })) },
    layoutByWorktree: ws.layout ? { [W]: ws.layout } : {},
    activeGroupIdByWorktree: ws.activeGroupId ? { [W]: ws.activeGroupId } : {},
  }
}

function workspaceOf(slice: ReturnType<typeof sliceOf>): WorkspaceTabs {
  return {
    groups: (slice.groupsByWorktree[W] ?? []).map(({ worktreeId: _w, ...group }) => group),
    layout: slice.layoutByWorktree[W] ?? null,
    activeGroupId: slice.activeGroupIdByWorktree[W] ?? null,
  }
}

/** Run one of Orca's actions over the workspace; null when Orca made no change. */
function run(ws: WorkspaceTabs, act: (actions: ReturnType<typeof actionsOver>) => boolean): WorkspaceTabs | null {
  const store = { state: sliceOf(ws) }
  return act(actionsOver(store)) ? workspaceOf(store.state) : null
}

function actionsOver(store: { state: ReturnType<typeof sliceOf> }) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const set = (patch: any) => { store.state = { ...store.state, ...(typeof patch === 'function' ? patch(store.state) : patch) } }
  // Orca's get answers its whole AppState; the actions here read only the slice's fields this store holds.
  const get = () => store.state as never
  return { ...createTabsDropActions(set, get), ...createTabsMoveActions(set, get) }
}

/** A drag's drop (Orca's resolveTabDragDrop and commitTabDragDrop, tab-drag-drop-commit.ts:67-79,133-160,216-263, through moveTabToGroup,
 *  tab-move-to-pane-column.ts:105-132): into another group at `index` (its end without one), or with a direction, into
 *  a new group split beside `groupId`. The dropped tab is active in its group and that group is active. */
export function dropTab(ws: WorkspaceTabs, tabId: string, target: { groupId: string; index?: number; splitDirection?: SplitDirection }): WorkspaceTabs | null {
  return run(ws, (orca) => orca.dropUnifiedTab(tabId, target))
}

export type DropZone = 'center' | SplitDirection

/** Where a drag ends: a group's edge (a split), its body, or beside a tab on its strip. */
export type DropOver = { groupId: string; zone: DropZone; insert?: { tabId: string; side: 'left' | 'right' } }

/**
 * A tab drag's end, as Orca's resolveTabDragDrop decides it and commitTabDragDrop applies it (tab-drag-drop-commit.ts:42-163,
 * 194-275), for a drag that crossed no other tab on its way: an edge splits (dropUnifiedTab with a direction, :59-79,
 * 216-241); beside a tab of its own group it reorders (reorderWithinDisplayedOrder, then reorderUnifiedTabs through
 * reorderTabInGroup, :111-131, 243-253), of another group it moves there (storedIndexForDisplayedDrop, moveTabToGroup,
 * :133-147, 255-274); on another group's body it moves to its end (:150-160); on its
 * own group's body, or on itself, nothing changes. A drag never activates the tab it lifts (tab-strip-activation.ts
 * activates on a release that was no drag), and its end restores the activation it found
 * (tabs-drag-preview-actions.ts restoreDragActivationSnapshot, restoreSourceGroupActiveTabAfterDrop), so only the
 * move itself changes the active tabs and group. The strip is drawn in stored order here (Orca draws a bot's Home first,
 * displayedTabOrder; Fire's panes draw no Home tab). Null when nothing changes.
 */
export function commitDrop(ws: WorkspaceTabs, tabId: string, over: DropOver): WorkspaceTabs | null {
  const source = ws.groups.find((group) => group.tabOrder.includes(tabId))
  const target = ws.groups.find((group) => group.id === over.groupId)
  if (!source || !target) return null
  if (over.zone !== 'center') return dropTab(ws, tabId, { groupId: target.id, splitDirection: over.zone })
  if (over.insert) {
    if (over.insert.tabId === tabId) return null
    if (source.id === target.id) {
      const order = reorderWithinDisplayedOrder(target.tabOrder, tabId, over.insert.tabId, over.insert.side)
      return order ? reorderTabs(ws, target.id, order) : null
    }
    const index = storedIndexForDisplayedDrop(target.tabOrder, target.tabOrder, over.insert.tabId, over.insert.side)
    return dropTab(ws, tabId, { groupId: target.id, index })
  }
  return source.id === target.id ? null : dropTab(ws, tabId, { groupId: target.id })
}

/** Orca's reorderUnifiedTabs (tabs-label-actions.ts:160-190; the slice file reaches 3473 files, so this is its state
 *  change): the group takes the order, deduplicated; nothing else changes. Null when the order is the same. */
export function reorderTabs(ws: WorkspaceTabs, groupId: string, tabIds: string[]): WorkspaceTabs | null {
  const group = ws.groups.find((candidate) => candidate.id === groupId)
  if (!group) return null
  const tabOrder = dedupeTabOrder(tabIds)
  if (tabOrder.length === group.tabOrder.length && tabOrder.every((id, index) => id === group.tabOrder[index])) return null
  return { ...ws, groups: ws.groups.map((candidate) => (candidate.id === groupId ? { ...candidate, tabOrder } : candidate)) }
}

/** Orca's moveUnifiedTabToGroup: into another group; `activate` makes it that group's active tab and the active group. */
export function moveTab(ws: WorkspaceTabs, tabId: string, groupId: string, opts?: { index?: number; activate?: boolean }): WorkspaceTabs | null {
  return run(ws, (orca) => orca.moveUnifiedTabToGroup(tabId, groupId, { ...opts, recordInteraction: false }))
}

/** Orca's closeUnifiedTab, its change to the workspace's groups and layout (tabs-close-actions.ts:75-187): the next
 *  active tab is the group's last used one, else its right-hand neighbour (pickNextActiveTab); an emptied group leaves
 *  the layout only while another group remains, and the active group moves to the closed one's successor
 *  (collapseWorktreeGroupLayout). Null when no group holds the tab. */
export function closeTab(ws: WorkspaceTabs, tabId: string): WorkspaceTabs | null {
  const group = ws.groups.find((candidate) => candidate.tabOrder.includes(tabId))
  if (!group) return null
  const dedupedGroupOrder = dedupeTabOrder(group.tabOrder)
  const remainingOrder = dedupeTabOrder(dedupedGroupOrder.filter((id) => id !== tabId))
  const wasLastTab = remainingOrder.length === 0
  const allTabs = ws.groups.flatMap((candidate) => candidate.tabOrder.map((id) => ({ id })))
  const nextActiveTabId = group.activeTabId === tabId
    ? wasLastTab ? null : pickNextActiveTab(dedupedGroupOrder, group.recentTabIds, tabId, allTabs)
    : group.activeTabId ?? null
  const nextRecentTabIds = sanitizeRecentTabIds((group.recentTabIds ?? []).filter((id) => id !== tabId), remainingOrder)
  let groups: WorkspaceGroup[] = ws.groups.map((candidate) => candidate.id === group.id
    ? { ...candidate, activeTabId: nextActiveTabId, tabOrder: remainingOrder, recentTabIds: nextRecentTabIds }
    : candidate)
  let layout = ws.layout
  let activeGroupId = ws.activeGroupId
  if (wasLastTab && layout && groups.length > 1) {
    groups = groups.filter((candidate) => candidate.id !== group.id)
    const collapsed = collapseWorktreeGroupLayout(layout, activeGroupId ?? undefined, group.id, groups[0]?.id ?? null)
    layout = collapsed.layout
    activeGroupId = collapsed.activeGroupId ?? null
  }
  return { groups, layout, activeGroupId }
}

export { pickNextActiveTab }
