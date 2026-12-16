// Ported from stablyai/orca @ ccd4592: src/renderer/src/components/tab-group/tab-insertion.ts
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes:
//   1. Only resolveTabIndicatorEdges and its edge type are taken; the hovered spot is resolved in
//      tab-group-panel-split-target.ts (resolveStripInsertion) from Fire's drag geometry.
//   2. The bar's edge is handed to the strip's tabs through TabDropIndicatorContext (Orca passes TabBar's
//      `dropIndicator` prop to each SortableTab).
import { createContext } from 'react'
import type { TabInsertion } from './tab-drag-data'

export type TabIndicatorEdge = {
  visibleTabId: string
  side: 'left' | 'right'
}

/** The edge the insertion bar is drawn on: the next tab's left edge, or the last tab's right edge at the strip's end. */
export function resolveTabIndicatorEdges(
  orderedVisibleTabIds: string[],
  hoveredTabInsertion: TabInsertion | null
): TabIndicatorEdge[] {
  if (!hoveredTabInsertion || orderedVisibleTabIds.length === 0) {
    return []
  }

  const hoveredIndex = orderedVisibleTabIds.indexOf(hoveredTabInsertion.tabId)
  if (hoveredIndex === -1) {
    return []
  }

  const insertionIndex = hoveredIndex + (hoveredTabInsertion.side === 'right' ? 1 : 0)
  if (insertionIndex < orderedVisibleTabIds.length) {
    return [{ visibleTabId: orderedVisibleTabIds[insertionIndex]!, side: 'left' }]
  }
  return [{ visibleTabId: orderedVisibleTabIds[insertionIndex - 1]!, side: 'right' }]
}

/** Where the insertion bar is drawn while a tab or a chat row is dragged over a strip: a pane and one of its tabs. */
export const TabDropIndicatorContext = createContext<(TabIndicatorEdge & { groupId: string }) | null>(null)
