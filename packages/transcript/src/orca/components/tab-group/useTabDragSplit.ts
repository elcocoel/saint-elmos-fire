// Ported from stablyai/orca @ ccd4592: src/renderer/src/components/tab-group/useTabDragSplit.ts
//   (with the drag-update logic of tab-drag-hover-preview.ts and the commit step of tab-drag-drop-commit.ts)
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes:
//   1. Same sensor setup as Orca: its TabDragPointerSensor, activation distance 12 px, the same
//      pointerWithin-then-closestCenter collision detection, the pointer read through getDragPointer,
//      the pane geometry captured once at drag start, and targets resolved in onDragMove (onDragOver idle).
//   2. Orca's store, layout owner, webview passthrough, missed-end fallback and activation-preview
//      snapshot are not ported: the drop is handed to the host through `onDrop`.
//   3. Tab insertion in a strip (Orca's tab-insertion.ts): the tab under the pointer, as dnd-kit reports it (tabs are
//      droppable, Orca's useSortable), goes to resolveDropTarget, which places the drop beside it; the same target is
//      recomputed at drop, as Orca does, so the drop lands where the bar showed.
import { useCallback, useMemo, useRef, useState } from 'react'
import {
  closestCenter,
  pointerWithin,
  useSensor,
  useSensors,
  type CollisionDetection,
  type DragEndEvent,
  type DragMoveEvent,
  type DragOverEvent,
  type DragStartEvent
} from '@dnd-kit/core'
import type { Active, Over } from '@dnd-kit/core'
import type { TabGroup } from '../../shared/tab-types'
import { getDragPointer, recordTabDragPointer } from './tab-drag-pointer'
import { TabDragPointerSensor } from './tab-drag-pointer-sensor'
import { showsOnePane } from '../../store/split-store'
import { isTabDragData, type TabDragItemData } from './tab-drag-data'
import { resolveTabIndicatorEdges, type TabIndicatorEdge } from './tab-insertion'
import {
  captureTabGroupPanelGeometrySnapshot,
  resolveDropTarget,
  type HoveredTabDropTarget,
  type OverTab,
  type TabGroupPanelGeometrySnapshot
} from './tab-group-panel-split-target'

export const TAB_DRAG_ACTIVATION_DISTANCE_PX = 12

/** The tab under the pointer, when dnd-kit reports one (Orca: event.over with tab drag data). */
function overTabOf(event: { over: Over | null; active: Active }): OverTab | null {
  const data = event.over?.data.current
  return event.over && isTabDragData(data) ? { data, rect: event.over.rect } : null
}

function sameTarget(a: HoveredTabDropTarget | null, b: HoveredTabDropTarget | null): boolean {
  return a?.groupId === b?.groupId && a?.zone === b?.zone && a?.insert?.tabId === b?.insert?.tabId &&
    a?.insert?.side === b?.insert?.side
}

const collisionDetection: CollisionDetection = (args) => {
  const pointerCollisions = pointerWithin(args)
  return pointerCollisions.length > 0 ? pointerCollisions : closestCenter(args)
}

export function useTabDragSplit({
  groups,
  onDrop
}: {
  groups: Record<string, TabGroup>
  onDrop: (drag: TabDragItemData, target: HoveredTabDropTarget) => void
}) {
  const [activeDrag, setActiveDrag] = useState<TabDragItemData | null>(null)
  const [hoveredDropTarget, setHoveredDropTarget] = useState<HoveredTabDropTarget | null>(null)
  const dragGeometryRef = useRef<TabGroupPanelGeometrySnapshot | null>(null)
  const groupsRef = useRef(groups)
  groupsRef.current = groups

  // Why memoized: fresh options rebuild every tab's drag listeners and wake every tab through dnd-kit's context.
  const pointerSensorOptions = useMemo(
    () => ({ activationConstraint: { distance: TAB_DRAG_ACTIVATION_DISTANCE_PX } }),
    []
  )
  const pointerSensor = useSensor(TabDragPointerSensor, pointerSensorOptions)
  const sensors = useSensors(pointerSensor)

  const clearDragState = useCallback(() => {
    recordTabDragPointer(null)
    dragGeometryRef.current = null
    setActiveDrag(null)
    setHoveredDropTarget(null)
  }, [])

  const onDragStart = useCallback((event: DragStartEvent) => {
    const dragData = event.active.data.current
    if (!isTabDragData(dragData)) {
      clearDragState()
      return
    }
    setActiveDrag(dragData)
    dragGeometryRef.current = captureTabGroupPanelGeometrySnapshot(new Set(Object.keys(groupsRef.current)))
  }, [clearDragState])

  const handleDragUpdate = useCallback((event: DragMoveEvent | DragOverEvent) => {
    const dragData = event.active.data.current
    const geometry = dragGeometryRef.current
    const pointer = getDragPointer(event)
    if (!isTabDragData(dragData) || !geometry || !pointer) {
      setHoveredDropTarget((prev) => (prev === null ? prev : null))
      return
    }
    const target = resolveDropTarget({
      activeDrag: dragData, geometry, pointer, groups: groupsRef.current, overTab: overTabOf(event), onePane: showsOnePane()
    })
    setHoveredDropTarget((prev) => (sameTarget(prev, target) ? prev : target))
  }, [])

  const onDragMove = useCallback((event: DragMoveEvent) => handleDragUpdate(event), [handleDragUpdate])

  const onDragOver = useCallback((_event: DragOverEvent) => {
    // onDragMove already resolves split/insertion targets; avoid duplicate work in the same frame.
  }, [])

  const onDragEnd = useCallback(
    (event: DragEndEvent) => {
      const dragData = event.active.data.current
      const geometry = dragGeometryRef.current
      const pointer = getDragPointer(event)
      const target =
        isTabDragData(dragData) && geometry && pointer
          ? resolveDropTarget({
              activeDrag: dragData, geometry, pointer, groups: groupsRef.current, overTab: overTabOf(event), onePane: showsOnePane()
            })
          : null
      clearDragState()
      if (isTabDragData(dragData) && target) {
        onDrop(dragData, target)
      }
    },
    [clearDragState, onDrop]
  )

  // Orca's insertion bar: the edge it is drawn on, from the strip's visible tabs captured at drag start.
  const insert = hoveredDropTarget?.insert ?? null
  const stripTabs = hoveredDropTarget ? dragGeometryRef.current?.byGroupId.get(hoveredDropTarget.groupId)?.tabIds : undefined
  const edge: TabIndicatorEdge | undefined = insert && stripTabs ? resolveTabIndicatorEdges(stripTabs, insert)[0] : undefined
  const tabIndicator = useMemo(
    () => (edge && hoveredDropTarget ? { groupId: hoveredDropTarget.groupId, ...edge } : null),
    [edge?.visibleTabId, edge?.side, hoveredDropTarget?.groupId]
  )

  // Escape/aborted drags arrive here without onDragEnd; clear previews.
  const onDragCancel = useCallback(() => clearDragState(), [clearDragState])

  return {
    activeDrag,
    hoveredDropTarget,
    tabIndicator,
    collisionDetection,
    onDragCancel,
    onDragEnd,
    onDragMove,
    onDragOver,
    onDragStart,
    sensors
  }
}
