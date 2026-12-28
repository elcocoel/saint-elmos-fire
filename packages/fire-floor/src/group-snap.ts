// The window's row of groups (or of panes, with one group) when it scrolls sideways (window-group-frame.css): it snaps to
// their starts, so at rest the group at its start is whole, and a group that takes focus comes into view on a snap point,
// whole (snapReveal, as the tab strip's open tab does). The row's far end is where its groups end: no group ever grows
// past its own width to reach it, so a group opened beside the others never fills the window and hides them.
import { itemStarts, revealScrollDelta, snapReveal } from '@elmo/transcript/orca/components/tab-bar/tab-strip-reveal';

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

/** Brings what is in use in a group into view whole, moved no further than that: the group, or in a row too narrow for the
 *  group its pane in use. A row of panes with no group around it is given itself. */
export function revealInUse(group: Element): void {
  const row = rowOf(group)?.row;
  const pane = group.querySelector('[data-tab-group-id][data-in-view]');
  if (row === group) return pane ? revealInRow(pane) : undefined;
  if (!row || !pane || group.getBoundingClientRect().width <= row.clientWidth) return revealInRow(group);
  const past = () => {
    const [start] = itemStarts(row, [pane]);
    return revealScrollDelta(row.scrollLeft, row.clientWidth, start, start + pane.getBoundingClientRect().width);
  };
  if (Math.abs(past()) <= 0.5) return;
  revealInRow(group);
  row.scrollLeft += past();
}

/** How long the row rests after a person's own scroll before anything else moves it. */
const REST_MS = 150;

/** Keeps what is in use in a group whole in view as its row gets narrower (a side panel opening, a turned iPad): the
 *  group keeps its width, so its chat was left partly past the edge, and the app's message box went. A person scrolling
 *  the row is never moved: it comes back once they have let go and the row rests. Returns the stop. */
export function keepInView(group: Element): () => void {
  const row = rowOf(group)?.row;
  if (!row || typeof ResizeObserver === 'undefined') return () => {};
  let width = Infinity;
  let due = false;
  let touched = false;
  let rests = 0;
  let wait: ReturnType<typeof setTimeout> | undefined;
  const settle = () => {
    clearTimeout(wait);
    if (!due || touched) return;
    const left = rests - performance.now();
    if (left > 0) { wait = setTimeout(settle, left); return; }
    due = false;
    revealInUse(group);
  };
  const scrolls = () => { rests = performance.now() + REST_MS; };
  const down = () => { touched = true; };
  const up = () => { touched = false; scrolls(); settle(); };
  // What a finger set going runs on after it lifts.
  const runsOn = () => { if (touched || rests > performance.now()) scrolls(); };
  const watch = new ResizeObserver(([entry]) => {
    const now = entry?.contentRect.width ?? width;
    if (now < width && width !== Infinity) { due = true; settle(); }
    width = now;
  });
  watch.observe(row);
  const own: [string, () => void][] = [['wheel', scrolls], ['touchstart', down], ['touchend', up], ['touchcancel', up], ['scroll', runsOn]];
  for (const [name, heard] of own) row.addEventListener(name, heard, { passive: true });
  return () => {
    clearTimeout(wait);
    watch.disconnect();
    for (const [name, heard] of own) row.removeEventListener(name, heard);
  };
}
