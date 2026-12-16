// Adapted from Hermes Agent (https://github.com/NousResearch/hermes-agent @ 514e2cb), apps/desktop/src/app/hud/composer-drag.ts
// MIT License, Copyright (c) 2025 Nous Research (THIRD-PARTY-NOTICES.md)
import { type PointerEvent as ReactPointerEvent, useCallback, useEffect, useRef, useState } from 'react'

import { hudMessage } from './shell'

/** Hold anywhere on the HUD composer before the bar becomes draggable. Short
 *  enough to feel like grabbing it, long enough that a click still clicks. */
const LONG_PRESS_MS = 140
/** Slop before the hold is read as a text selection instead of a grab. */
const MOVE_TOLERANCE = 8

interface PressState {
  armed: boolean
  pointerId: number
  startX: number
  startY: number
  target: HTMLElement
}

function capturePointer(state: PressState): void {
  try {
    state.target.setPointerCapture?.(state.pointerId)
  } catch {
    // A renderer can reject capture after selection/native-drag bookkeeping.
    // Window capture-phase listeners below still keep the in-window gesture
    // alive, so a failed capture must not abort the drag altogether.
  }
}

function releasePointer(state: PressState): void {
  try {
    if (state.target.hasPointerCapture?.(state.pointerId)) {
      state.target.releasePointerCapture?.(state.pointerId)
    }
  } catch {
    // Pointer cancellation may invalidate the id before React cleans up.
  }
}

function moveHud() { hudMessage('hud.move') }

export function useHudComposerDrag(enabled: boolean) {
  const [grabbing, setGrabbing] = useState(false)
  const stateRef = useRef<PressState | null>(null)
  const timerRef = useRef<number | null>(null)

  const reset = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current)
      timerRef.current = null
    }

    const state = stateRef.current

    if (state) {
      if (state.armed) {
        hudMessage('hud.endMove')
      }

      releasePointer(state)
    }

    stateRef.current = null
    setGrabbing(false)
  }, [])

  const onPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      if (!enabled || event.button !== 0) {
        return
      }

      const target = event.currentTarget
      const state: PressState = {
        armed: false,
        pointerId: event.pointerId,
        startX: event.screenX,
        startY: event.screenY,
        target,
      }

      stateRef.current = state

      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current)
      }

      timerRef.current = window.setTimeout(() => {
        const state = stateRef.current

        if (!state || state.armed) {
          return
        }

        state.armed = true
        hudMessage('hud.beginMove')
        setGrabbing(true)

        // Capture so the moves keep arriving once the cursor outruns the bar,
        // and drop the caret so the drag isn't also extending a selection.
        capturePointer(state)

        if (document.activeElement instanceof HTMLElement) {
          document.activeElement.blur()
        }
      }, LONG_PRESS_MS)
    },
    [enabled]
  )

  useEffect(() => {
    if (!enabled) {
      return
    }

    const onMove = (event: PointerEvent) => {
      const state = stateRef.current

      if (!state || event.pointerId !== state.pointerId) {
        return
      }

      if (!state.armed) {
        if (
          Math.abs(event.screenX - state.startX) > MOVE_TOLERANCE ||
          Math.abs(event.screenY - state.startY) > MOVE_TOLERANCE
        ) {
          reset()
        }

        return
      }

      event.preventDefault()
      moveHud()
    }

    const onUp = (event: PointerEvent | MouseEvent) => {
      const state = stateRef.current
      const pointerId = 'pointerId' in event ? event.pointerId : state?.pointerId

      if (!state || pointerId !== state.pointerId) {
        return
      }

      // A completed hold is a grab, not a click on whatever was underneath it.
      if (state.armed) {
        window.addEventListener('click', click => click.stopPropagation(), { capture: true, once: true })
      }

      reset()
    }

    // Crossing a display often cancels the pointer without a matching up.
    // Ending the grab there is what parks the HUD on the first monitor; snap
    // to the native cursor and keep the hold so the next move (or mouseup)
    // can finish on the other display.
    const onCancel = (event: PointerEvent) => {
      const state = stateRef.current

      if (!state || event.pointerId !== state.pointerId) {
        return
      }

      if (!state.armed) {
        reset()

        return
      }

      event.preventDefault()
      moveHud()
      capturePointer(state)
    }

    window.addEventListener('pointermove', onMove, true)
    window.addEventListener('pointerup', onUp, true)
    window.addEventListener('mouseup', onUp, true)
    window.addEventListener('pointercancel', onCancel, true)

    return () => {
      window.removeEventListener('pointermove', onMove, true)
      window.removeEventListener('pointerup', onUp, true)
      window.removeEventListener('mouseup', onUp, true)
      window.removeEventListener('pointercancel', onCancel, true)
    }
  }, [enabled, reset])

  useEffect(() => reset, [reset])

  return { grabbing, onPointerDown }
}
