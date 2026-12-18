// The window's row of groups (or of panes, with one group) when it scrolls sideways (window-group-frame.css): it snaps to
// their starts, so at rest the group at its start is whole. Two things CSS can't do, here:
//   - its furthest place is a group's start too: the last group grows by the room the groups before it leave, so at the
//     far end it fills the window, worked out when the row or what it holds changes size, never on a scroll;
//   - a group that takes focus comes into view on a snap point, whole (snapReveal, as the tab strip's open tab does).
import { useEffect, type RefObject } from 'react';
import { itemStarts, snapReveal } from '@elmo/transcript/orca/components/tab-bar/tab-strip-reveal';

/** The snap points of the row a group or pane is in, and the row. */
function rowOf(item: Element): { row: HTMLElement; items: Element[] } | null {
  const row = item.closest<HTMLElement>('.fm-window-groups') ?? item.closest<HTMLElement>('.fm-panes');
  if (!row) return null;
  const grouped = row.classList.contains('fm-window-groups');
  return { row, items: [...row.querySelectorAll(grouped ? '[data-window-group]' : '[data-tab-group-id]')] };
}

/** The room after the last items that makes the row's furthest place an item's start (px; 0 while it doesn't scroll). */
export function endRoom(starts: readonly number[], contentWidth: number, width: number): number {
  if (contentWidth <= width + 0.5) return 0;
  const furthest = contentWidth - width;
  const next = starts.filter((start) => start >= furthest - 0.5).sort((a, b) => a - b)[0];
  return next === undefined ? 0 : Math.max(0, next - furthest);
}

/** Keeps the row's far end on a group's start while it lives: the last group grows by the room the groups before it
 *  leave, so at the far end it fills the window to its edge. `row` is .fm-window-groups or .fm-panes; `layout` is what
 *  it shows (a new one: its groups are looked at again). Worked out when the row or a group changes size, never on a
 *  scroll; the width goes on the last group alone. */
export function useSnapEnd(rowRef: RefObject<HTMLElement | null>, layout: unknown): void {
  useEffect(() => {
    const row = rowRef.current;
    if (!row || typeof ResizeObserver === 'undefined') return;
    let frame = 0;
    let grown: HTMLElement | null = null;
    let fill = 0;
    const items = () => [...row.querySelectorAll<HTMLElement>(row.classList.contains('fm-window-groups') ? '[data-window-group]' : '[data-tab-group-id]')];
    const fit = () => {
      frame = 0;
      const all = items();
      const ends = all.map((item) => item.getBoundingClientRect().right);
      const last = all[ends.lastIndexOf(Math.max(...ends))] ?? null;
      const room = endRoom(itemStarts(row, all), row.scrollWidth - fill, row.clientWidth);
      if (last === grown && Math.abs(room - fill) <= 0.5) return;
      const base = last ? last.getBoundingClientRect().width - (last === grown ? fill : 0) : 0;
      if (grown && grown !== last) grown.style.removeProperty('min-width');
      grown = room > 0.5 ? last : null;
      fill = grown ? room : 0;
      if (grown) grown.style.minWidth = `${base + room}px`;
      else last?.style.removeProperty('min-width');
    };
    const later = () => { if (!frame) frame = requestAnimationFrame(fit); };
    const watch = new ResizeObserver(later);
    watch.observe(row);
    for (const item of items()) watch.observe(item);
    later();
    return () => {
      watch.disconnect();
      if (frame) cancelAnimationFrame(frame);
      grown?.style.removeProperty('min-width');
    };
  }, [rowRef, layout]);
}

/** Brings a group (or pane) into view whole, on one of its row's snap points; nothing moves when it already shows. */
export function revealInRow(item: Element): void {
  const found = rowOf(item);
  if (!found) return;
  const { row, items } = found;
  const [start] = itemStarts(row, [item]);
  const to = snapReveal(itemStarts(row, items), row.scrollLeft, row.clientWidth, row.scrollWidth - row.clientWidth,
    start, start + item.getBoundingClientRect().width);
  if (Math.abs(to - row.scrollLeft) > 0.5) row.scrollLeft = to;
}
