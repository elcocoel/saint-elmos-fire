// Ported from stablyai/orca @ ccd4592: src/renderer/src/components/tab-group/tab-group-panel-split-target.ts
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes:
//   1. Panes are found by Orca's own markers ([data-tab-group-body-id] on the pane body, whose parent is the
//      pane panel), without Orca's per-worktree attribute: Fire has one layout.
//   2. resolveDropTarget keeps Orca's order: an edge band of the panel (resolvePaneColumnEdgeZone, 20 %)
//      opens a split; anywhere else on the panel's body merges the tab into that pane ("center").
//      Orca's frame-drawn-server-tab and no-op checks, which need its store, are left out; a drop that
//      would split a pane's only tab beside itself is refused here instead.
//   3. Orca reserves a pane's tab strip for insertion (resolveActivePaneColumnSplitTarget and tab-insertion.ts): over a
//      tab, the drop goes on the side of the tab the pointer is on (its midpoint), into that pane's group. Fire resolves
//      it here from the tab dnd-kit reports under the pointer (`overTab`); over the strip's empty space it goes after the
//      last tab (Orca's closestCenter fallback lands on the nearest tab). Each entry keeps its strip's visible tab ids.
//   4. Where the window shows one pane (a phone, split-store's setOnePane) no drop opens a split: the tab went into a
//      pane out of sight.

import { resolvePaneColumnEdgeZone, type PaneColumnSplitTarget } from './tab-drop-zone'
import type { TabDragItemData, TabDropZone, TabInsertion } from './tab-drag-data'
import type { TabGroup } from '../../shared/tab-types'

export type TabGroupPanelGeometryEntry = {
  groupId: string
  panelRect: DOMRect
  bodyRect: DOMRect
  /** The tabs shown in this pane's strip, in order. */
  tabIds: string[]
}

export type TabGroupPanelGeometrySnapshot = {
  entries: TabGroupPanelGeometryEntry[]
  byGroupId: Map<string, TabGroupPanelGeometryEntry>
}

export type HoveredTabDropTarget = {
  groupId: string
  zone: TabDropZone
  panelRect: DOMRect
  /** A drop on the pane's tab strip: the spot it goes to (zone is then 'center'). */
  insert?: TabInsertion
}

/** The tab dnd-kit finds under the pointer: its drag data and its box. */
export type OverTab = { data: TabDragItemData; rect: { left: number; width: number } }

export function captureTabGroupPanelGeometrySnapshot(groupIds?: ReadonlySet<string>): TabGroupPanelGeometrySnapshot {
  const bodies = document.querySelectorAll<HTMLElement>('[data-tab-group-body-id]')
  const entries: TabGroupPanelGeometryEntry[] = []
  for (const body of bodies) {
    const groupId = body.dataset.tabGroupBodyId
    const panelElement = body.parentElement
    if (!groupId || !panelElement || (groupIds && !groupIds.has(groupId))) {
      continue
    }
    const strip = panelElement.querySelector<HTMLElement>('[data-tab-group-strip-id]')
    const tabIds = strip
      ? [...strip.querySelectorAll<HTMLElement>('[data-testid="sortable-tab"][data-tab-id]')].map((tab) => tab.dataset.tabId!)
      : []
    entries.push({
      groupId,
      panelRect: panelElement.getBoundingClientRect(),
      bodyRect: body.getBoundingClientRect(),
      tabIds
    })
  }
  return {
    entries,
    byGroupId: new Map(entries.map((entry) => [entry.groupId, entry]))
  }
}

export function findTabGroupPanelUnderPointer(
  geometry: TabGroupPanelGeometrySnapshot,
  pointer: { x: number; y: number }
): TabGroupPanelGeometryEntry | null {
  for (const entry of geometry.entries) {
    const { panelRect } = entry
    if (
      pointer.x >= panelRect.left &&
      pointer.x <= panelRect.right &&
      pointer.y >= panelRect.top &&
      pointer.y <= panelRect.bottom
    ) {
      return entry
    }
  }
  return null
}

/** Orca's strip insertion: the spot beside the hovered tab, or after the last one over the strip's empty space. */
export function resolveStripInsertion({
  activeDrag,
  entry,
  pointer,
  overTab
}: {
  activeDrag: TabDragItemData
  entry: TabGroupPanelGeometryEntry
  pointer: { x: number; y: number }
  overTab?: OverTab | null
}): TabInsertion | null {
  const over = overTab && overTab.data.groupId === entry.groupId && entry.tabIds.includes(overTab.data.unifiedTabId)
    ? overTab
    : null
  if (over) {
    if (over.data.unifiedTabId === activeDrag.unifiedTabId) {
      return null
    }
    return { tabId: over.data.unifiedTabId, side: pointer.x < over.rect.left + over.rect.width / 2 ? 'left' : 'right' }
  }
  const last = entry.tabIds.filter((id) => id !== activeDrag.unifiedTabId).at(-1)
  return last ? { tabId: last, side: 'right' } : null
}

export function resolveDropTarget({
  activeDrag,
  geometry,
  pointer,
  groups,
  overTab,
  onePane
}: {
  activeDrag: TabDragItemData
  geometry: TabGroupPanelGeometrySnapshot
  pointer: { x: number; y: number }
  groups: Record<string, TabGroup>
  overTab?: OverTab | null
  onePane?: boolean
}): HoveredTabDropTarget | null {
  const entry = findTabGroupPanelUnderPointer(geometry, pointer)
  if (!entry) {
    return null
  }
  if (pointer.y < entry.bodyRect.top) {
    // The strip is for insertion, never a split (Orca: "Reserve tab-strip hovers for insertion/reordering").
    const insert = resolveStripInsertion({ activeDrag, entry, pointer, overTab })
    if (!insert) {
      return null
    }
    const { panelRect, bodyRect } = entry
    const stripRect = new DOMRect(panelRect.left, panelRect.top, panelRect.width, Math.max(0, bodyRect.top - panelRect.top))
    return { groupId: entry.groupId, zone: 'center', panelRect: stripRect, insert }
  }
  const zone: PaneColumnSplitTarget['zone'] | null = onePane ? null : resolvePaneColumnEdgeZone(entry.panelRect, pointer, {
    bodyRect: entry.bodyRect
  })
  const sourceIsOnlyTab =
    activeDrag.groupId === entry.groupId && (groups[entry.groupId]?.tabOrder.length ?? 0) <= 1
  if (zone) {
    // Splitting a pane's only tab out beside itself would leave the same layout.
    return sourceIsOnlyTab ? null : { groupId: entry.groupId, zone, panelRect: entry.panelRect }
  }
  const inBody =
    pointer.y >= entry.bodyRect.top &&
    pointer.y <= entry.bodyRect.bottom &&
    pointer.x >= entry.bodyRect.left &&
    pointer.x <= entry.bodyRect.right
  if (!inBody || activeDrag.groupId === entry.groupId) {
    return null
  }
  return { groupId: entry.groupId, zone: 'center', panelRect: entry.bodyRect }
}
