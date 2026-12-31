// Ported from stablyai/orca @ ccd4592: src/renderer/src/components/tab-group/TabGroupSplitNodeTree.tsx
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes:
//   1. ResizeHandle follows Orca 1.4.301's (read in its renderer build): the drag moves the line by the pointer's
//      travel from where it was grabbed, over the split's size less the handle's; the 15–85% clamp never snaps a split
//      that already sits outside it; the gesture listens on the window and ends on release, cancel, lost capture, a
//      move with no button held, a new press of the same pointer, a window blur or a hidden page; a second pointer
//      never takes it over. Orca's gutter look, tab-row grab regions, second-pane minimum width and webview
//      pass-through are left out (Fire draws its own line and has no webviews or window controls in the panes).
//   2. SplitNode keeps Orca's flex recursion (flex: ratio 1 0%, a ResizeHandle between the two children,
//      node paths "first"/"second" joined by ".") and its edge-touch / border-suppression rules, but a
//      leaf renders the host's pane through `renderLeaf(groupId, edges)` instead of Orca's TabGroupPanel,
//      and a finished drag commits through `onRatioChange` instead of Orca's store / layout owner.
//   3. A finger grabs the line across 44 points, over the controls beside it: a drag moves the line, a tap goes to the
//      control under it (@elmo/ui/edge-tap).
//   4. Imports: React's types come from a type import (Orca's tsconfig provides the React namespace globally).
//   5. A split and its two sides are marked (`fm-split`, `fm-split-side`), so a host can hold them at their panes'
//      minimum and scroll instead of crushing a pane (Fire's floor: fire-floor/src/window-group-frame.css).
//   6. A finger on the line holds the page as a lifted thing does (@elmo/ui/finger-hold's fingerEdge): iOS selects no
//      text while the line is held, between this finger and a second one neither.
//   7. A drag starts from the split as it is on screen (startingRatio): a side held at its panes' minimum (5) is wider
//      than its share says, and counted from the share the line would stand still under the hand until it caught up.
import type * as React from 'react'
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { edgeTap } from '@elmo/ui/edge-tap'
import { fingerEdge } from '@elmo/ui/finger-hold'
import type { TabGroupLayoutNode } from '../../shared/tab-types'

export const MIN_RATIO = 0.15
export const MAX_RATIO = 0.85

/** The split's ratio as last drawn (the two sides' grow factors in their inline flex), or null when they don't say. */
function drawnRatio(first: HTMLElement, second: HTMLElement): number | null {
  const a = Number.parseFloat(first.style.flexGrow)
  const b = Number.parseFloat(second.style.flexGrow)
  return !Number.isFinite(a) || !Number.isFinite(b) || a + b <= 0 ? null : a / (a + b)
}

/** The split's ratio as measured on screen. */
function measuredRatio(first: HTMLElement, second: HTMLElement, isHorizontal: boolean): number {
  const a = first.getBoundingClientRect()
  const b = second.getBoundingClientRect()
  const size = isHorizontal ? a.width : a.height
  const total = size + (isHorizontal ? b.width : b.height)
  return total > 0 ? size / total : 0.5
}

/** Where a drag starts: the drawn ratio while the screen shows it (within a pixel), else what the screen shows. */
export function startingRatio(drawn: number | null, measured: number, availablePx: number): number {
  return drawn !== null && Math.abs(drawn - measured) * availablePx <= 1 ? drawn : measured
}

/**
 * Orca's drag: the first side's new share after the pointer has travelled from `startPos` to `pos`, over the split's
 * size less the handle's (`availablePx`), with the split itself moved or resized meanwhile. Clamped to 15–85%, never
 * past where the drag began (a split already outside that range doesn't snap). Null when there is no room.
 */
export function dragRatio({
  startRatio,
  startPos,
  pos,
  startContainerPos,
  containerPos,
  startAvailablePx,
  availablePx
}: {
  startRatio: number
  startPos: number
  pos: number
  startContainerPos: number
  containerPos: number
  startAvailablePx: number
  availablePx: number
}): number | null {
  if (availablePx <= 0) {
    return null
  }
  const ratio =
    containerPos === startContainerPos && availablePx === startAvailablePx
      ? startRatio + (pos - startPos) / availablePx
      : (pos - startPos + startContainerPos - containerPos + startRatio * startAvailablePx) / availablePx
  return Math.min(Math.max(MAX_RATIO, startRatio), Math.max(Math.min(MIN_RATIO, startRatio), ratio))
}

export function ResizeHandle({
  direction,
  onResizeStart,
  onResizeEnd,
  onRatioChange
}: {
  direction: 'horizontal' | 'vertical'
  onResizeStart: () => void
  onResizeEnd?: () => void
  onRatioChange: (ratio: number) => void
}): React.JSX.Element {
  const isHorizontal = direction === 'horizontal'
  const [dragging, setDragging] = useState(false)
  const activeResizeCleanupRef = useRef<((updateDragging?: boolean) => void) | null>(null)

  useEffect(
    () => () => {
      activeResizeCleanupRef.current?.(false)
    },
    []
  )

  const onPointerDown = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      event.preventDefault()
      // Why: a second pointer must not steal or finalize the active gesture.
      if (activeResizeCleanupRef.current) {
        return
      }
      const handle = event.currentTarget
      const container = handle.parentElement
      if (!container) {
        return
      }
      const firstPane = handle.previousElementSibling as HTMLElement | null
      const secondPane = handle.nextElementSibling as HTMLElement | null
      if (!firstPane || !secondPane) {
        return
      }
      onResizeStart()
      setDragging(true)
      // A held divider, as the window's sashes say it (side-pane's panel-width.ts): the composers under it wait and
      // fit their controls once, on release (ComposerFit's afterSashRelease), not on every move.
      container.setAttribute('data-sizing', 'pane')
      handle.setPointerCapture(event.pointerId)
      const releaseFinger = fingerEdge(event)
      const startRect = container.getBoundingClientRect()
      const handleRect = handle.getBoundingClientRect()
      const handlePx = isHorizontal ? handleRect.width : handleRect.height
      const startPos = isHorizontal ? event.clientX : event.clientY
      const startAvailablePx = (isHorizontal ? startRect.width : startRect.height) - handlePx
      const startRatio = startingRatio(drawnRatio(firstPane, secondPane), measuredRatio(firstPane, secondPane, isHorizontal), startAvailablePx)
      let draggedRatio: number | null = null
      const tap = edgeTap(handle, event)

      const follow = (moveEvent: PointerEvent): void => {
        const rect = container.getBoundingClientRect()
        const ratio = dragRatio({
          startRatio,
          startPos,
          pos: isHorizontal ? moveEvent.clientX : moveEvent.clientY,
          startContainerPos: isHorizontal ? startRect.left : startRect.top,
          containerPos: isHorizontal ? rect.left : rect.top,
          startAvailablePx,
          availablePx: (isHorizontal ? rect.width : rect.height) - handlePx
        })
        if (ratio === null) {
          return
        }
        draggedRatio = ratio
        // Write pane styles during drag to avoid 60–120 global store updates per second; commit once on release.
        firstPane.style.flex = `${ratio} 1 0%`
        secondPane.style.flex = `${1 - ratio} 1 0%`
      }

      const onPointerMove = (moveEvent: PointerEvent): void => {
        if (moveEvent.pointerId !== event.pointerId) {
          return
        }
        // A move with no button held: the release was missed (outside the window), so the gesture is over.
        if (moveEvent.buttons === 0) {
          cleanup()
        } else if (tap.dragging(moveEvent)) {
          follow(moveEvent)
        }
      }

      let cleaned = false
      const cleanup = (updateDragging = true): void => {
        if (cleaned) {
          return
        }
        cleaned = true
        releaseFinger()
        container.removeAttribute('data-sizing')
        onResizeEnd?.()
        if (draggedRatio !== null) {
          onRatioChange(draggedRatio)
        }
        if (updateDragging) {
          setDragging(false)
        }
        try {
          if (handle.hasPointerCapture(event.pointerId)) {
            handle.releasePointerCapture(event.pointerId)
          }
        } catch {
          // Best effort: unmount cleanup can run after Chromium has already dropped capture.
        }
        window.removeEventListener('pointermove', onPointerMove)
        window.removeEventListener('pointerup', onPointerUp)
        window.removeEventListener('pointercancel', onPointerCancel)
        handle.removeEventListener('lostpointercapture', onLostPointerCapture)
        window.removeEventListener('blur', onBlur)
        document.removeEventListener('visibilitychange', onVisibilityChange)
        window.removeEventListener('pointerdown', onPointerDownAgain, true)
        if (activeResizeCleanupRef.current === cleanup) {
          activeResizeCleanupRef.current = null
        }
      }

      const onPointerUp = (upEvent: PointerEvent): void => {
        if (upEvent.pointerId === event.pointerId) {
          if (draggedRatio !== null) {
            follow(upEvent)
          }
          cleanup()
          tap.pass(upEvent)
        }
      }

      const onPointerCancel = (cancelEvent: PointerEvent): void => {
        if (cancelEvent.pointerId === event.pointerId) {
          cleanup()
        }
      }

      const onLostPointerCapture = (lostEvent: PointerEvent): void => {
        if (lostEvent.pointerId === event.pointerId) {
          cleanup()
        }
      }

      const onBlur = (): void => cleanup()

      // A new press of the same pointer: its release never reached us, so the old gesture ends here.
      const onPointerDownAgain = (downEvent: PointerEvent): void => {
        if (downEvent.pointerId === event.pointerId) {
          cleanup()
        }
      }

      const onVisibilityChange = (): void => {
        if (document.visibilityState === 'hidden') {
          cleanup()
        }
      }

      window.addEventListener('pointermove', onPointerMove)
      window.addEventListener('pointerup', onPointerUp)
      window.addEventListener('pointercancel', onPointerCancel)
      handle.addEventListener('lostpointercapture', onLostPointerCapture)
      window.addEventListener('blur', onBlur)
      document.addEventListener('visibilitychange', onVisibilityChange)
      window.addEventListener('pointerdown', onPointerDownAgain, true)
      activeResizeCleanupRef.current = cleanup
    },
    [isHorizontal, onRatioChange, onResizeStart, onResizeEnd]
  )

  return (
    <div
      className={`tab-group-split-resize-handle ${
        isHorizontal ? 'is-vertical' : 'is-horizontal'
      }${dragging ? ' is-dragging' : ''}`}
      onPointerDown={onPointerDown}
    />
  )
}

/** Where a leaf sits: Orca's edge-touch and border-suppression facts, passed to the host's pane. */
export type LeafEdges = {
  touchesTopEdge: boolean
  touchesRightEdge: boolean
  touchesLeftEdge: boolean
  touchesBottomEdge: boolean
  suppressLeftBorder: boolean
  suppressRightBorder: boolean
  suppressBottomBorder: boolean
}

function SplitNode({
  node,
  nodePath,
  renderLeaf,
  onRatioChange,
  touchesTopEdge,
  touchesRightEdge,
  touchesLeftEdge,
  touchesBottomEdge,
  suppressLeftBorder,
  suppressRightBorder,
  suppressBottomBorder
}: {
  node: TabGroupLayoutNode
  nodePath: string
  renderLeaf: (groupId: string, edges: LeafEdges) => ReactNode
  onRatioChange: (nodePath: string, ratio: number) => void
} & LeafEdges): React.JSX.Element {
  if (node.type === 'leaf') {
    return (
      <>
        {renderLeaf(node.groupId, {
          touchesTopEdge,
          touchesRightEdge,
          touchesLeftEdge,
          touchesBottomEdge,
          suppressLeftBorder,
          suppressRightBorder,
          suppressBottomBorder
        })}
      </>
    )
  }

  const isHorizontal = node.direction === 'horizontal'
  const ratio = node.ratio ?? 0.5

  return (
    <div
      className="fm-split flex flex-1 min-w-0 min-h-0 overflow-hidden"
      style={{ flexDirection: isHorizontal ? 'row' : 'column' }}
    >
      <div className="fm-split-side flex min-w-0 min-h-0 overflow-hidden" style={{ flex: `${ratio} 1 0%` }}>
        <SplitNode
          node={node.first}
          nodePath={nodePath.length > 0 ? `${nodePath}.first` : 'first'}
          renderLeaf={renderLeaf}
          onRatioChange={onRatioChange}
          touchesTopEdge={touchesTopEdge}
          touchesRightEdge={isHorizontal ? false : touchesRightEdge}
          touchesLeftEdge={touchesLeftEdge}
          touchesBottomEdge={isHorizontal ? touchesBottomEdge : false}
          suppressLeftBorder={suppressLeftBorder}
          // The resize handle owns the inner seam; pane borders would stack into extra lines.
          suppressRightBorder={isHorizontal ? true : suppressRightBorder}
          suppressBottomBorder={isHorizontal ? suppressBottomBorder : true}
        />
      </div>
      <ResizeHandle
        direction={node.direction}
        onResizeStart={() => {}}
        onRatioChange={(nextRatio) => onRatioChange(nodePath, nextRatio)}
      />
      <div className="fm-split-side flex min-w-0 min-h-0 overflow-hidden" style={{ flex: `${1 - ratio} 1 0%` }}>
        <SplitNode
          node={node.second}
          nodePath={nodePath.length > 0 ? `${nodePath}.second` : 'second'}
          renderLeaf={renderLeaf}
          onRatioChange={onRatioChange}
          touchesTopEdge={isHorizontal ? touchesTopEdge : false}
          touchesRightEdge={touchesRightEdge}
          touchesLeftEdge={isHorizontal ? false : touchesLeftEdge}
          touchesBottomEdge={touchesBottomEdge}
          suppressLeftBorder={isHorizontal ? true : suppressLeftBorder}
          suppressRightBorder={suppressRightBorder}
          suppressBottomBorder={suppressBottomBorder}
        />
      </div>
    </div>
  )
}

/** Host this chrome-free tree in a sized flex container or panes collapse; the host owns drag scope and outer seams. */
export function TabGroupSplitNodeTree({
  layout,
  renderLeaf,
  onRatioChange,
  rootTouchesBottomEdge = false
}: {
  layout: TabGroupLayoutNode
  renderLeaf: (groupId: string, edges: LeafEdges) => ReactNode
  onRatioChange: (nodePath: string, ratio: number) => void
  /** True when the host's own chrome bounds the tree's bottom edge (no border-b to paint). */
  rootTouchesBottomEdge?: boolean
}): React.JSX.Element {
  return (
    <SplitNode
      node={layout}
      nodePath=""
      renderLeaf={renderLeaf}
      onRatioChange={onRatioChange}
      touchesTopEdge={true}
      touchesRightEdge={true}
      touchesLeftEdge={true}
      touchesBottomEdge={rootTouchesBottomEdge}
      suppressLeftBorder={false}
      suppressRightBorder={false}
      suppressBottomBorder={false}
    />
  )
}
