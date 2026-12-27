// Ported from stablyai/orca @ ccd4592: src/renderer/src/components/tab-group/tab-drag-pointer-sensor.ts
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes:
//   1. Touch (Fire runs on the iPad; Orca's sensor is mouse-only): a finger lifts a tab or a chat row after a short
//      hold (TAB_DRAG_TOUCH_HOLD_MS, within TAB_DRAG_TOUCH_TOLERANCE_PX), so a swipe that starts on one still scrolls
//      the rail or the strip; the mouse and the pen keep Orca's 12 px distance. Once a drag is under way, the
//      gesture's touch moves are kept from the browser (no pan, so no pointercancel), and a non-passive touchmove
//      listener stays on the window while a drag layer is mounted (the static setup), which iOS needs for that. The
//      same code lifts everything else a finger drags (@elmo/ui/finger-hold). The window's focus ends no finger's drag.
//   2. A drag is its own pointer's: another pointer's move, up or cancel is not this drag's. iOS says "pointerup" for
//      a second finger the moment it lands, which dropped the tab where it was.
import type { PointerEvent as ReactPointerEvent } from 'react'
import type {
  Activators,
  DistanceMeasurement,
  PointerActivationConstraint,
  PointerSensorOptions,
  SensorInstance,
  SensorProps
} from '@dnd-kit/core'
import { HOLD_SLOP_PX, LIFT_MS, ownFinger, readyForFingers } from '@elmo/ui/finger-hold'
import { recordTabDragPointer } from './tab-drag-pointer'

type PointerCoordinates = { x: number; y: number }

const DEFAULT_COORDINATES: PointerCoordinates = { x: 0, y: 0 }
const TAB_DRAG_EARLY_MOVE_CONFIRMATION_MS = 50
const TAB_DRAG_CONFIRMED_DISTANCE_SAMPLE_COUNT = 2
/** Fire, touch: the hold that lifts a tab or a row, and how far a finger may wander in it: everything's (finger-hold). */
export const TAB_DRAG_TOUCH_HOLD_MS = LIFT_MS
export const TAB_DRAG_TOUCH_TOLERANCE_PX = HOLD_SLOP_PX

/** Fire: the activation for this gesture. A touch holds; the mouse and the pen keep the host's constraint. */
export function tabDragActivationFor(
  pointerType: string | undefined,
  constraint: PointerActivationConstraint | undefined
): PointerActivationConstraint | undefined {
  if (pointerType !== 'touch' || !constraint) {
    return constraint
  }
  return { delay: TAB_DRAG_TOUCH_HOLD_MS, tolerance: TAB_DRAG_TOUCH_TOLERANCE_PX }
}

type ListenerEntry = {
  eventName: string
  handler: EventListener
  options?: AddEventListenerOptions | boolean
  target: EventTarget
}

class ListenerBag {
  private readonly listeners: ListenerEntry[] = []

  add<T extends Event>(
    target: EventTarget | null,
    eventName: string,
    handler: (event: T) => void,
    options?: AddEventListenerOptions | boolean
  ): void {
    if (!target) {
      return
    }
    const listener = handler as EventListener
    target.addEventListener(eventName, listener, options)
    this.listeners.push({ eventName, handler: listener, options, target })
  }

  removeAll = (): void => {
    for (const { eventName, handler, options, target } of this.listeners) {
      target.removeEventListener(eventName, handler, options)
    }
    this.listeners.length = 0
  }
}

function isDistanceConstraint(
  constraint: PointerActivationConstraint
): constraint is Extract<PointerActivationConstraint, { distance: DistanceMeasurement }> {
  return 'distance' in constraint
}

function isDelayConstraint(
  constraint: PointerActivationConstraint
): constraint is Extract<PointerActivationConstraint, { delay: number }> {
  return 'delay' in constraint
}

function getOwnerDocument(target: EventTarget | null): Document {
  if (target instanceof Document) {
    return target
  }
  if (target instanceof Node) {
    return target.ownerDocument ?? document
  }
  return document
}

function getPointerCoordinates(event: Event): PointerCoordinates | null {
  if ('clientX' in event && 'clientY' in event) {
    const pointerEvent = event as PointerEvent
    return { x: pointerEvent.clientX, y: pointerEvent.clientY }
  }
  return null
}

function subtractCoordinates(
  start: PointerCoordinates,
  current: PointerCoordinates
): PointerCoordinates {
  return {
    x: start.x - current.x,
    y: start.y - current.y
  }
}

function hasExceededDistance(delta: PointerCoordinates, measurement: DistanceMeasurement): boolean {
  const dx = Math.abs(delta.x)
  const dy = Math.abs(delta.y)

  if (typeof measurement === 'number') {
    return Math.hypot(dx, dy) > measurement
  }
  if ('x' in measurement && 'y' in measurement) {
    return dx > measurement.x && dy > measurement.y
  }
  if ('x' in measurement) {
    return dx > measurement.x
  }
  if ('y' in measurement) {
    return dy > measurement.y
  }
  return false
}

export function shouldActivateTabDragFromDistanceSample({
  elapsedMs,
  overThresholdSampleCount
}: {
  elapsedMs: number
  overThresholdSampleCount: number
}): boolean {
  // Require another sample or a short grace period because the first post-focus motion can be stale/coalesced.
  return (
    elapsedMs >= TAB_DRAG_EARLY_MOVE_CONFIRMATION_MS ||
    overThresholdSampleCount >= TAB_DRAG_CONFIRMED_DISTANCE_SAMPLE_COUNT
  )
}

export class TabDragPointerSensor implements SensorInstance {
  static activators: Activators<PointerSensorOptions> = [
    {
      eventName: 'onPointerDown',
      handler: (
        { nativeEvent: event }: ReactPointerEvent,
        { onActivation }: PointerSensorOptions
      ): boolean => {
        if (!event.isPrimary || event.button !== 0) {
          return false
        }
        onActivation?.({ event })
        return true
      }
    }
  ]

  static setup(): () => void {
    return readyForFingers()
  }

  autoScrollEnabled = true

  private activated = false
  private ended = false
  private readonly document: Document
  private readonly initialCoordinates: PointerCoordinates
  private readonly pointerDownTime = performance.now()
  private readonly props: SensorProps<PointerSensorOptions>
  private readonly activationConstraint: PointerActivationConstraint | undefined
  private readonly documentListeners = new ListenerBag()
  private readonly pointerListeners = new ListenerBag()
  private readonly windowListeners = new ListenerBag()
  private overThresholdSampleCount = 0
  private releaseFinger: (() => void) | null = null
  private timeoutId: number | null = null

  constructor(props: SensorProps<PointerSensorOptions>) {
    this.props = props
    this.activationConstraint = tabDragActivationFor(
      (props.event as PointerEvent).pointerType,
      props.options.activationConstraint
    )
    this.document = getOwnerDocument(props.event.target)
    const pointerDownCoordinates = getPointerCoordinates(props.event)
    this.initialCoordinates = pointerDownCoordinates ?? DEFAULT_COORDINATES
    // Why: replaces the previous gesture's pointer, which outlives it so onDragEnd can read it.
    recordTabDragPointer(pointerDownCoordinates)
    this.handleStart = this.handleStart.bind(this)
    this.handleMove = this.handleMove.bind(this)
    this.handleEnd = this.handleEnd.bind(this)
    this.handleCancel = this.handleCancel.bind(this)
    this.handleKeydown = this.handleKeydown.bind(this)
    this.removeTextSelection = this.removeTextSelection.bind(this)
    this.attach()
  }

  private attach(): void {
    const win = this.document.defaultView
    const { bypassActivationConstraint } = this.props.options
    const activationConstraint = this.activationConstraint

    this.pointerListeners.add(this.document, 'pointermove', this.handleMove, { passive: false })
    this.pointerListeners.add(this.document, 'pointerup', this.handleEnd)
    this.pointerListeners.add(this.document, 'pointercancel', this.handleCancel)
    this.windowListeners.add(win, 'resize', this.handleCancel)
    this.windowListeners.add(win, 'dragstart', preventDefault)
    this.windowListeners.add(win, 'visibilitychange', this.handleCancel)
    this.windowListeners.add(win, 'contextmenu', preventDefault)
    this.windowListeners.add(win, 'blur', this.handleCancel)
    // Fire: iOS gives the window the focus in the middle of a hold (its own long press found the menu that just opened).
    // A finger's drag ends by pointerup or pointercancel.
    if ((this.props.event as PointerEvent).pointerType !== 'touch') {
      this.windowListeners.add(win, 'focus', this.handleCancel)
    }
    this.documentListeners.add(this.document, 'keydown', this.handleKeydown)

    if (!activationConstraint) {
      this.handleStart()
      return
    }
    if (
      bypassActivationConstraint?.({
        activeNode: this.props.activeNode,
        event: this.props.event,
        options: this.props.options
      })
    ) {
      this.handleStart()
      return
    }
    if (isDelayConstraint(activationConstraint)) {
      this.timeoutId = window.setTimeout(this.handleStart, activationConstraint.delay)
      this.handlePending(activationConstraint)
      return
    }
    this.handlePending(activationConstraint)
  }

  private detach(): void {
    this.ended = true
    this.releaseFinger?.()
    this.pointerListeners.removeAll()
    this.windowListeners.removeAll()
    window.setTimeout(this.documentListeners.removeAll, 50)
    if (this.timeoutId !== null) {
      window.clearTimeout(this.timeoutId)
      this.timeoutId = null
    }
  }

  private handlePending(
    constraint: PointerActivationConstraint,
    offset?: PointerCoordinates | undefined
  ): void {
    this.props.onPending(this.props.active, constraint, this.initialCoordinates, offset)
  }

  private handleStart(): void {
    if (this.activated || this.ended) {
      return
    }
    this.activated = true
    // Fire: a lifted tab or row moves with the finger; the browser must not take the gesture as a pan.
    if ((this.props.event as PointerEvent).pointerType === 'touch') {
      this.releaseFinger = ownFinger(this.document, (this.props.event as PointerEvent).pointerId)
    }
    this.documentListeners.add(this.document, 'click', stopPropagation, { capture: true })
    this.removeTextSelection()
    this.documentListeners.add(this.document, 'selectionchange', this.removeTextSelection)
    this.props.onStart(this.initialCoordinates)
  }

  /** Fire: an event of another pointer (a second finger), with this drag's own still down. */
  private anothers(event?: Event): boolean {
    const id = (event as PointerEvent | undefined)?.pointerId
    return id !== undefined && id !== (this.props.event as PointerEvent).pointerId
  }

  private handleMove(event: PointerEvent): void {
    if (this.ended || this.anothers(event)) {
      return
    }
    const coordinates = getPointerCoordinates(event)
    const activationConstraint = this.activationConstraint
    if (!coordinates) {
      return
    }
    recordTabDragPointer(coordinates)
    const delta = subtractCoordinates(this.initialCoordinates, coordinates)

    if (!this.activated && activationConstraint) {
      if (isDistanceConstraint(activationConstraint)) {
        if (
          activationConstraint.tolerance != null &&
          hasExceededDistance(delta, activationConstraint.tolerance)
        ) {
          this.handleCancel()
          return
        }
        if (hasExceededDistance(delta, activationConstraint.distance)) {
          this.overThresholdSampleCount += 1
          if (
            shouldActivateTabDragFromDistanceSample({
              elapsedMs: performance.now() - this.pointerDownTime,
              overThresholdSampleCount: this.overThresholdSampleCount
            })
          ) {
            this.handleStart()
            return
          }
        } else {
          this.overThresholdSampleCount = 0
        }
      }
      if (
        isDelayConstraint(activationConstraint) &&
        hasExceededDistance(delta, activationConstraint.tolerance)
      ) {
        this.handleCancel()
        return
      }
      this.handlePending(activationConstraint, delta)
      return
    }

    if (event.cancelable) {
      event.preventDefault()
    }
    this.props.onMove(coordinates)
  }

  private handleEnd(event?: Event): void {
    if (this.ended || this.anothers(event)) {
      return
    }
    this.detach()
    if (!this.activated) {
      this.props.onAbort(this.props.active)
    }
    this.props.onEnd()
  }

  private handleCancel(event?: Event): void {
    if (this.ended || this.anothers(event)) {
      return
    }
    this.detach()
    if (!this.activated) {
      this.props.onAbort(this.props.active)
    }
    this.props.onCancel()
  }

  private handleKeydown(event: KeyboardEvent): void {
    if (event.code === 'Escape') {
      this.handleCancel()
    }
  }

  private removeTextSelection(): void {
    this.document.getSelection()?.removeAllRanges()
  }
}

function preventDefault(event: Event): void {
  event.preventDefault()
}

function stopPropagation(event: Event): void {
  event.stopPropagation()
}
