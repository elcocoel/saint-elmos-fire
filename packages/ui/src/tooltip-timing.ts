// Fire's tooltip timing: Orca's, in one place ("people shouldn't have to hover very long to see what
// something is or what it does"). Orca's renderer (1.4.255) opens a control's tooltip after 400 ms of hover (its
// TooltipProvider default is 600 ms but the controls pass 400), shows it at once on keyboard focus, and never keeps it
// open under the pointer (disableHoverableContent). Fire adds the usual skip window on top: once one tooltip has been
// open, moving to the next control shows its name at once, so a run along the rail reads like a list, not a wait.
//
// Pure and clock-injected so the delays are unit tested (packages/ui/test/tooltip-timing.test.mts).

/** How long the pointer rests on a control before its name appears. */
export const TOOLTIP_DELAY_MS = 300
/** After a tooltip closes, how long the next control shows its name at once. */
export const TOOLTIP_SKIP_MS = 400

export interface TooltipClock {
  now(): number
  setTimeout(fn: () => void, ms: number): unknown
  clearTimeout(handle: unknown): void
}

export interface TooltipTiming {
  /** The pointer came to a control: show after the delay, or at once inside the skip window. */
  hover(show: (instant: boolean) => void): void
  /** Keyboard focus: show at once. */
  focus(show: (instant: boolean) => void): void
  /** The pointer left, the control was pressed, focus moved, Escape: cancel a pending show; returns whether one was open. */
  leave(hide?: () => void): void
  readonly isOpen: boolean
}

const realClock: TooltipClock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
}

export function createTooltipTiming(
  options: { delay?: number; skip?: number; clock?: TooltipClock } = {},
): TooltipTiming {
  const delay = options.delay ?? TOOLTIP_DELAY_MS
  const skip = options.skip ?? TOOLTIP_SKIP_MS
  const clock = options.clock ?? realClock
  let pending: unknown = null
  let open = false
  let closedAt = Number.NEGATIVE_INFINITY

  const cancel = () => {
    if (pending !== null) clock.clearTimeout(pending)
    pending = null
  }
  const reveal = (show: (instant: boolean) => void, instant: boolean) => {
    cancel()
    open = true
    show(instant)
  }
  return {
    hover(show) {
      cancel()
      if (open || clock.now() - closedAt < skip) return reveal(show, true) // warm: no wait, no motion
      pending = clock.setTimeout(() => reveal(show, false), delay)
    },
    focus(show) {
      reveal(show, false)
    },
    leave(hide) {
      cancel()
      if (!open) return
      open = false
      closedAt = clock.now()
      hide?.()
    },
    get isOpen() {
      return open
    },
  }
}
