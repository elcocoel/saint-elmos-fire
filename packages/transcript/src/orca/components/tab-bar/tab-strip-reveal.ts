// Ported from stablyai/orca @ ccd4592:
//   src/renderer/src/components/tab-bar/tab-strip-slot-geometry.ts (revealTabStripSlot: scroll the strip just enough
//     to show a tab, the start edge first)
//   src/renderer/src/components/tab-bar/tab-strip-overflow-navigation.ts (onWheel: a vertical wheel scrolls the
//     strip sideways)
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes: only these two parts of Orca's overflow navigation. Orca's sticky active dock,
// scroll buttons and scroll anchor are not ported. The strip hides its scrollbar, so before this an active tab past
// the strip's end (the ninth chat opened at 1440 px) stayed out of sight, and a mouse wheel could not reach it.
'use client';

import { useEffect, type RefObject } from 'react';

/**
 * How far to scroll a strip so the tab spanning [left, right] (page px) is in view: negative to the start, positive
 * to the end, 0 when it already shows. Orca's revealTabStripSlot without the dock.
 */
export function revealScrollDelta(viewLeft: number, clientWidth: number, left: number, right: number): number {
  if (left < viewLeft) return left - viewLeft;
  if (right > viewLeft + clientWidth) return Math.min(left - viewLeft, right - viewLeft - clientWidth);
  return 0;
}

/** Keep the strip's active tab in view, and let a vertical wheel scroll the strip (Orca's tab strip). */
export function useTabStripReveal(stripRef: RefObject<HTMLElement | null>, activeTabId: string | null, tabCount: number): void {
  useEffect(() => {
    const strip = stripRef.current;
    if (!strip || !activeTabId) return;
    const tab = strip.querySelector<HTMLElement>(`[data-tab-id="${CSS.escape(activeTabId)}"]`);
    if (!tab) return;
    const box = tab.getBoundingClientRect();
    const viewLeft = strip.getBoundingClientRect().left + strip.clientLeft;
    const delta = revealScrollDelta(viewLeft, strip.clientWidth, box.left, box.right);
    if (delta !== 0) strip.scrollLeft += delta;
  }, [stripRef, activeTabId, tabCount]);

  useEffect(() => {
    const strip = stripRef.current;
    if (!strip) return;
    const onWheel = (event: WheelEvent): void => {
      if (Math.abs(event.deltaY) > Math.abs(event.deltaX) && strip.scrollWidth > strip.clientWidth) {
        event.preventDefault();
        strip.scrollLeft += event.deltaY;
      }
    };
    strip.addEventListener('wheel', onWheel, { passive: false });
    return () => strip.removeEventListener('wheel', onWheel);
  }, [stripRef]);
}
