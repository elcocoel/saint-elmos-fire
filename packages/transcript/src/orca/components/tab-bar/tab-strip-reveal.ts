// Ported from stablyai/orca @ ccd4592:
//   src/renderer/src/components/tab-bar/tab-strip-slot-geometry.ts (revealTabStripSlot: scroll the strip just enough
//     to show a tab, the start edge first)
//   src/renderer/src/components/tab-bar/tab-strip-overflow-navigation.ts (onWheel: a vertical wheel scrolls the
//     strip sideways)
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes: only these two parts of Orca's overflow navigation. Orca's sticky active dock,
// scroll buttons and scroll anchor are not ported. The strip hides its scrollbar, so before this an active tab past
// the strip's end (the ninth chat opened at 1440 px) stayed out of sight, and a mouse wheel could not reach it.
// The strip snaps to its tabs' starts (orca-theme.css), so the reveal lands on one: the open tab whole, and the tab at
// the strip's start whole too (snapReveal; the window's groups use it the same way, fire-floor/src/group-snap.ts).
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

/**
 * Where a scroller that snaps to its items' starts goes to show the item spanning [start, end] (content px) whole:
 * where it is when the item already shows; else the item's own start when it lies before, or the first item start from
 * which its end shows when it lies past the end. Never past `max`, the furthest the scroller goes.
 */
export function snapReveal(starts: readonly number[], scroll: number, width: number, max: number, start: number, end: number): number {
  if (start >= scroll - 0.5 && end <= scroll + width + 0.5) return scroll;
  const clamp = (x: number): number => Math.min(Math.max(x, 0), max);
  if (start < scroll) return clamp(start);
  const places = starts.map(clamp).sort((x, y) => x - y);
  return places.find((place) => place >= end - width - 0.5 && place <= start + 0.5) ?? clamp(start);
}

/** Item starts in a scroller's content (px from its scrolled content's start). */
export function itemStarts(scroller: HTMLElement, items: Iterable<Element>): number[] {
  const left = scroller.getBoundingClientRect().left + scroller.clientLeft - scroller.scrollLeft;
  return [...items].map((item) => item.getBoundingClientRect().left - left);
}

/** The strip's width has come to rest after this. */
const REST_MS = 80;

/** Scroll the strip just enough to show a tab whole. */
function revealTab(strip: HTMLElement, tabId: string): void {
  const tab = strip.querySelector<HTMLElement>(`[data-tab-id="${CSS.escape(tabId)}"]`);
  if (!tab) return;
  const slots = [...strip.children];
  const starts = itemStarts(strip, slots);
  const slot = tab.closest('.terminal-tab-strip > *') ?? tab;
  const at = starts[slots.indexOf(slot)] ?? itemStarts(strip, [slot])[0];
  const width = slot.getBoundingClientRect().width;
  const to = snapReveal(starts, strip.scrollLeft, strip.clientWidth, strip.scrollWidth - strip.clientWidth, at, at + width);
  if (Math.abs(to - strip.scrollLeft) > 0.5) strip.scrollLeft = to;
}

/** Keep the strip's active tab in view, and let a vertical wheel scroll the strip (Orca's tab strip). */
export function useTabStripReveal(stripRef: RefObject<HTMLElement | null>, activeTabId: string | null, tabCount: number): void {
  useEffect(() => {
    if (stripRef.current && activeTabId) revealTab(stripRef.current, activeTabId);
  }, [stripRef, activeTabId, tabCount]);

  // A panel opened beside the chat, or a narrower window: the open tab comes back in view once the width rests.
  useEffect(() => {
    const strip = stripRef.current;
    if (!strip || !activeTabId || typeof ResizeObserver !== 'function') return;
    let width = Infinity;
    let rest: ReturnType<typeof setTimeout> | undefined;
    const observer = new ResizeObserver(([entry]) => {
      const narrower = entry.contentRect.width < width;
      width = entry.contentRect.width;
      if (!narrower) return;
      clearTimeout(rest);
      rest = setTimeout(() => revealTab(strip, activeTabId), REST_MS);
    });
    observer.observe(strip);
    return () => { clearTimeout(rest); observer.disconnect(); };
  }, [stripRef, activeTabId]);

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
