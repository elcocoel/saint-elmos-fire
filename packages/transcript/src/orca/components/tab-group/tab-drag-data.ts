// Ported from stablyai/orca @ ccd4592: src/renderer/src/components/tab-group/tab-drag-data.ts
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes:
//   1. TabSplitDirection is defined here (Orca: store/slices/tabs/tabs-slice-contract.ts, same union).
//   2. TabDragItemData describes a Fire chat tab: unifiedTabId is the Orca chat's sessionId, and
//      groupId is null when the drag starts on a sidebar row rather than in a pane's tab strip.
//      Orca's worktreeId, tabType, iconPath and TuiAgent fields are dropped.
//   3. canDropTabIntoPaneBody takes the groups map directly (no per-worktree level).
//   4. TabInsertion (Orca: HoveredTabInsertion in tab-insertion.ts, without its groupId) names the spot in a strip a
//      dropped tab goes to: beside a visible tab, on its left or right.

import type { TabGroup } from '../../shared/tab-types'

export type TabSplitDirection = 'left' | 'right' | 'up' | 'down'

export type TabDropZone = 'center' | TabSplitDirection

export type TabDragItemData = {
  kind: 'tab'
  /** The pane the tab is dragged from; null for a chat dragged in from the sidebar. */
  groupId: string | null
  unifiedTabId: string
  label: string
  agent?: string | null
  color?: string | null
}

/** A spot in a pane's tab strip: beside `tabId`, on its left or right. */
export type TabInsertion = {
  tabId: string
  side: 'left' | 'right'
}

export type TabPaneDropData = {
  kind: 'pane-body'
  groupId: string
}

export function canDropTabIntoPaneBody({
  activeDrag,
  groups,
  overGroupId
}: {
  activeDrag: TabDragItemData | null
  groups: Record<string, TabGroup>
  overGroupId: string
}): boolean {
  if (!activeDrag) {
    return false
  }

  const overGroup = groups[overGroupId]
  if (!overGroup) {
    return false
  }

  return activeDrag.groupId !== overGroupId || overGroup.tabOrder.length > 1
}

export function isTabDragData(value: unknown): value is TabDragItemData {
  return Boolean(value) && typeof value === 'object' && (value as TabDragItemData).kind === 'tab'
}

export function isPaneDropData(value: unknown): value is TabPaneDropData {
  return (
    Boolean(value) && typeof value === 'object' && (value as TabPaneDropData).kind === 'pane-body'
  )
}
