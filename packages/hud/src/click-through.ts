// Adapted from Hermes Agent (https://github.com/NousResearch/hermes-agent @ 514e2cb), apps/desktop/src/app/hud/click-through.ts
// MIT License, Copyright (c) 2025 Nous Research (THIRD-PARTY-NOTICES.md)
import { shell, hudMessage } from './shell'
import { type RefObject, useEffect } from 'react'

/**
 * Whether the OS window should hand the mouse to whatever is behind it.
 *
 * `hit` is what the document reports under the cursor, `active` what holds
 * focus; both are answered against the shell by where they sit in the tree.
 *
 * - Anything that CONTAINS the shell is the scaffolding the HUD hangs in — the
 *   React mount, `<body>`, the document. Those are full-window and
 *   hit-testable, so a hit on one means the cursor is over nothing. Naming them
 *   was the earlier mistake: the list had `<body>` and `<html>` and missed
 *   `#root`, so every point in the window reported something and the window
 *   never went transparent at all.
 * - Focus BESIDE the shell is a portalled dialog, popover or menu, and it owns
 *   the next click — including the one outside itself that dismisses it, which
 *   the hit test cannot see coming. That pins the window solid.
 * - Focus INSIDE the shell is normally the HUD's resting state — except for
 *   the composer caret. On Windows the native window must stay solid while the
 *   editor owns focus: making it click-through can immediately reactivate the
 *   application underneath, steal the caret, and collapse the transcript.
 */
export function hudIgnoresMouse(
  root: Element,
  hit: Element | null,
  active: Element | null,
  windowFocused: boolean
): boolean {
  // A long-press drag in progress owns the window until it lets go. The cursor
  // outruns the window it is moving, so the hit test goes empty mid-drag and
  // would otherwise hand the mouse away underneath the user's own hand.
  if (root.querySelector('[data-hud-grabbing]') !== null) {
    return false
  }

  const overSomething = hit !== null && !hit.contains(root)

  const composerFocused =
    windowFocused &&
    active !== null &&
    root.contains(active) &&
    active.closest('textarea') !== null

  const overlayFocused = windowFocused && active !== null && (
    (!root.contains(active) && !active.contains(root)) || active.closest(':popover-open') !== null
  )

  return !composerFocused && !overSomething && !overlayFocused
}

/** WebKit stops delivering mousemove once NSPanel ignores mouse events. The
 * prototype sends the cursor in page coordinates until the controls re-arm. */
export function useHudClickThrough(rootRef: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const root = rootRef.current
    const setIgnoreMouse = (ignore: boolean) => hudMessage('hud.hitTest', { ignore })

    if (!root || !shell()?.capabilities.includes('hud.hitTest')) {
      return
    }

    let ignoring: boolean | null = null
    // Where the cursor was last seen, so a focus change can re-decide without
    // waiting for the next move (blurring with the cursor parked on the bar
    // must not make the bar untouchable until you jiggle the mouse).
    let point: { x: number; y: number } | null = null

    // Hit-test rather than enumerate. Everything the HUD doesn't want to catch
    // — the shell's dead space, the sheet, the faded band — is
    // `pointer-events: none` in the stylesheet, so whatever the document hands
    // back is something real: the bar, a control, the exit chip, a popover, a
    // dialog. Listing those instead is how links and dialogs ended up
    // unclickable, since portalled overlays live outside the shell.
    const apply = () => {
      const hit = point ? document.elementFromPoint(point.x, point.y) : null
      const next = hudIgnoresMouse(root, hit, document.activeElement, document.hasFocus())

      if (ignoring !== next) {
        ignoring = next
        setIgnoreMouse(next)
      }
    }

    const onMove = (event: MouseEvent) => {
      point = { x: event.clientX, y: event.clientY }
      apply()
    }

    const onCursor = (event: Event) => {
      point = (event as CustomEvent<typeof point>).detail
      apply()
    }
    window.addEventListener('fire:hud-cursor', onCursor)
    hudMessage('hud.cursor')

    // Whenever we stop knowing where the cursor is, hand the window back. Solid
    // is only ever right under a cursor we can still see: the last point we saw
    // is usually the bar, and holding that answer means the whole rectangle
    // keeps eating clicks long after the cursor has left for another app. It
    // costs nothing to give up — `forward: true` keeps the moves arriving while
    // ignoring, so the bar is solid again well before a click reaches it.
    const onLost = () => {
      point = null
      apply()
    }

    apply()
    window.addEventListener('mousemove', onMove)
    window.addEventListener('blur', onLost)
    window.addEventListener('focus', apply)
    document.addEventListener('mouseleave', onLost)
    document.addEventListener('focusin', apply)
    document.addEventListener('focusout', apply)

    return () => {
      setIgnoreMouse(false)
      window.removeEventListener('fire:hud-cursor', onCursor)
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('blur', onLost)
      window.removeEventListener('focus', apply)
      document.removeEventListener('mouseleave', onLost)
      document.removeEventListener('focusin', apply)
      document.removeEventListener('focusout', apply)
    }
  }, [rootRef])
}
