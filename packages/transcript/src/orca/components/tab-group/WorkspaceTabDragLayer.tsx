// Ported from stablyai/orca @ ccd4592: src/renderer/src/components/tab-group/WorkspaceTabDragLayer.tsx
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes:
//   1. One DndContext over the whole window (the sidebar's chat rows and the panes' tab strips are both drag
//      sources), fed by the ported useTabDragSplit, with Orca's autoScroll off and its DragOverlay ghost.
//   2. Orca's TabDragProvider context is not ported (only its terminals read it). The centre merge preview,
//      which Orca draws inside TabGroupPanel, is drawn here with Orca's TabGroupDropOverlay over the body.
//   3. dnd-kit does not hand focus back to the dragged row or tab after a drop (accessibility.restoreFocus
//      false), and the pressed row or tab is blurred when the drag ends: in Fire a focused button
//      would take the push-to-talk Space.
//   4. A drop on a tab strip shows Orca's insertion bar on a tab's edge (TabDropIndicatorContext, read by SortableTab)
//      and no pane overlay.
//   5. While a tab or a chat is carried, every transcript holds still (transcript-hold.ts) and is back where it was
//      when the carry ends, dropped or not.
import { useEffect, useRef } from 'react'
import type * as React from 'react'
import { createPortal } from 'react-dom'
import { DndContext, DragOverlay } from '@dnd-kit/core'
import TabDragPreview from '../tab-bar/TabDragPreview'
import TabGroupDropOverlay from './TabGroupDropOverlay'
import TabPaneColumnSplitDragOverlay from './TabPaneColumnSplitDragOverlay'
import { useTabDragSplit } from './useTabDragSplit'
import { TabDropIndicatorContext } from './tab-insertion'
import type { TabDragItemData } from './tab-drag-data'
import { holdTranscripts } from './transcript-hold'
import type { HoveredTabDropTarget } from './tab-group-panel-split-target'
import type { TabGroup } from '../../shared/tab-types'

/** Share one drag scope across strips, sidebar rows and pane bodies so duplicate DndContexts cannot compete for the same tabs. */
export function WorkspaceTabDragLayer({
  groups,
  onDrop,
  children
}: {
  groups: Record<string, TabGroup>
  onDrop: (drag: TabDragItemData, target: HoveredTabDropTarget) => void
  children: React.ReactNode
}): React.JSX.Element {
  const dragSplit = useTabDragSplit({ groups, onDrop })
  const target = dragSplit.hoveredDropTarget
  // Fire: the pressed row or tab lets go of focus when the drag ends (push-to-talk keeps Space).
  const releaseFocus = (): void => {
    const active = document.activeElement
    if (active instanceof HTMLElement && active.closest('[data-session-id], [role="tab"]')) active.blur()
  }
  // Fire: the transcripts hold still for the carry; released before the drop is handed on, so each is back where it was.
  const releaseHold = useRef<(() => void) | null>(null)
  const release = (): void => {
    releaseHold.current?.()
    releaseHold.current = null
  }
  useEffect(() => release, [])

  return (
    <DndContext
      sensors={dragSplit.sensors}
      collisionDetection={dragSplit.collisionDetection}
      onDragStart={(event) => {
        release()
        releaseHold.current = holdTranscripts()
        dragSplit.onDragStart(event)
      }}
      onDragMove={dragSplit.onDragMove}
      onDragOver={dragSplit.onDragOver}
      onDragEnd={(event) => {
        release()
        releaseFocus()
        dragSplit.onDragEnd(event)
      }}
      onDragCancel={() => {
        release()
        releaseFocus()
        dragSplit.onDragCancel()
      }}
      // Disable edge autoscroll because moving tabs re-resolve hover targets and create a multi-group feedback loop.
      autoScroll={false}
      // Fire: nothing keeps keyboard focus after a drop, so a held Space stays push-to-talk.
      accessibility={{ restoreFocus: false }}
    >
      <TabDropIndicatorContext.Provider value={dragSplit.tabIndicator}>{children}</TabDropIndicatorContext.Provider>
      {/* Keep the source tab anchored while a portal ghost follows the cursor beyond the clipped strip. */}
      <DragOverlay dropAnimation={null}>
        {dragSplit.activeDrag ? <TabDragPreview drag={dragSplit.activeDrag} /> : null}
      </DragOverlay>
      {target && target.zone !== 'center' ? (
        <TabPaneColumnSplitDragOverlay panelRect={target.panelRect} zone={target.zone} />
      ) : null}
      {target && target.zone === 'center' && !target.insert
        ? createPortal(
            <div
              aria-hidden="true"
              className="pointer-events-none fixed z-[10001]"
              style={{
                top: target.panelRect.top,
                left: target.panelRect.left,
                width: target.panelRect.width,
                height: target.panelRect.height
              }}
            >
              <TabGroupDropOverlay zone="center" fillContainer />
            </div>,
            document.body
          )
        : null}
    </DndContext>
  )
}
