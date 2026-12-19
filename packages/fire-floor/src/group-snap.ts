// The window's row of groups (or of panes, with one group) when it scrolls sideways (window-group-frame.css): it snaps to
// their starts, so at rest the group at its start is whole, and a group that takes focus comes into view on a snap point,
// whole (snapReveal, as the tab strip's open tab does). The row's far end is where its groups end: no group ever grows
// past its own width to reach it, so a group opened beside the others never fills the window and hides them.
import { itemStarts, snapReveal } from '@elmo/transcript/orca/components/tab-bar/tab-strip-reveal';

/** The snap points of the row a group or pane is in, and the row. */
function rowOf(item: Element): { row: HTMLElement; items: Element[] } | null {
  const row = item.closest<HTMLElement>('.fm-window-groups') ?? item.closest<HTMLElement>('.fm-panes');
  if (!row) return null;
  const grouped = row.classList.contains('fm-window-groups');
  return { row, items: [...row.querySelectorAll(grouped ? '[data-window-group]' : '[data-tab-group-id]')] };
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
