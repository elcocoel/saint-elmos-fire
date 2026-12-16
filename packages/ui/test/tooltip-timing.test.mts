import assert from 'node:assert/strict'
import test from 'node:test'

import { TOOLTIP_DELAY_MS, TOOLTIP_SKIP_MS, createTooltipTiming, type TooltipClock } from '../src/tooltip-timing.ts'

/** A hand-turned clock: timers fire only when the test advances it. */
function fakeClock() {
  let t = 0
  let next = 1
  const timers = new Map<number, { at: number; fn: () => void }>()
  const clock: TooltipClock = {
    now: () => t,
    setTimeout: (fn, ms) => {
      const id = next++
      timers.set(id, { at: t + ms, fn })
      return id
    },
    clearTimeout: (h) => void timers.delete(h as number),
  }
  const advance = (ms: number) => {
    const to = t + ms
    for (;;) {
      const due = [...timers].filter(([, v]) => v.at <= to).sort((a, b) => a[1].at - b[1].at)[0]
      if (!due) break
      t = due[1].at
      timers.delete(due[0])
      due[1].fn()
    }
    t = to
  }
  return { clock, advance }
}

test('the first hover waits the delay, then shows', () => {
  const { clock, advance } = fakeClock()
  const timing = createTooltipTiming({ clock })
  let shown = 0
  timing.hover(() => shown++)
  advance(TOOLTIP_DELAY_MS - 1)
  assert.equal(shown, 0)
  advance(1)
  assert.equal(shown, 1)
  assert.equal(timing.isOpen, true)
})

test('leaving before the delay shows nothing', () => {
  const { clock, advance } = fakeClock()
  const timing = createTooltipTiming({ clock })
  let shown = 0
  timing.hover(() => shown++)
  advance(200)
  timing.leave()
  advance(1000)
  assert.equal(shown, 0)
  assert.equal(timing.isOpen, false)
})

test('moving to the next control right after one closed shows at once', () => {
  const { clock, advance } = fakeClock()
  const timing = createTooltipTiming({ clock })
  timing.hover(() => {})
  advance(TOOLTIP_DELAY_MS)
  let hidden = 0
  timing.leave(() => hidden++)
  assert.equal(hidden, 1)
  advance(TOOLTIP_SKIP_MS - 1)
  let shown = 0
  timing.hover(() => shown++)
  assert.equal(shown, 1, 'inside the skip window, no wait')
})

test('after the skip window the wait is back', () => {
  const { clock, advance } = fakeClock()
  const timing = createTooltipTiming({ clock })
  timing.hover(() => {})
  advance(TOOLTIP_DELAY_MS)
  timing.leave()
  advance(TOOLTIP_SKIP_MS)
  let shown = 0
  timing.hover(() => shown++)
  assert.equal(shown, 0)
  advance(TOOLTIP_DELAY_MS)
  assert.equal(shown, 1)
})

test('hovering while another is open swaps at once', () => {
  const { clock, advance } = fakeClock()
  const timing = createTooltipTiming({ clock })
  timing.hover(() => {})
  advance(TOOLTIP_DELAY_MS)
  let shown = 0
  timing.hover(() => shown++)
  assert.equal(shown, 1)
})

test('keyboard focus shows at once, and a pending hover is cancelled by it', () => {
  const { clock, advance } = fakeClock()
  const timing = createTooltipTiming({ clock })
  let hovered = 0
  let focused = 0
  timing.hover(() => hovered++)
  timing.focus(() => focused++)
  advance(2000)
  assert.equal(focused, 1)
  assert.equal(hovered, 0)
})

test('a short hover intent, then a skip window a little longer than it', () => {
  assert.equal(TOOLTIP_DELAY_MS, 300)
  assert.ok(TOOLTIP_SKIP_MS >= TOOLTIP_DELAY_MS)
})

test('only a warm neighbour is told to appear without motion', () => {
  const { clock, advance } = fakeClock()
  const timing = createTooltipTiming({ clock })
  const seen: boolean[] = []
  timing.hover((instant) => seen.push(instant))
  advance(TOOLTIP_DELAY_MS)
  timing.hover((instant) => seen.push(instant))
  timing.leave()
  timing.focus((instant) => seen.push(instant))
  assert.deepEqual(seen, [false, true, false])
})
