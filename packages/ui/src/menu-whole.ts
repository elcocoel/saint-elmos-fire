// A menu that hangs under its row, inside the list it scrolls with, is cut where the list ends: the last rows of a
// long list showed one line of theirs. `keepMenuWhole` moves an opened menu to where all of it shows, inside whatever
// would cut it (the list, the panel, the window): above its row when it fits there, as a menu at the foot of a screen
// opens upward; else up by what lies past the lower edge, as the chat's own menu does at the window's edge
// (ChatMenu.tsx), and no higher than the upper edge. A menu with room below stays where it was.

const EDGE = 8; // px kept between the menu and the edge, as ChatMenu keeps

type Box = { top: number; bottom: number };
type Node = { parentElement: Node | null; getBoundingClientRect(): Box };

/** How far up a menu at `menu`, hanging under `anchor`, goes to show whole between `top` and `bottom`. */
export function liftToFit(menu: Box, anchor: Box, top: number, bottom: number, edge = EDGE): number {
  const over = menu.bottom + edge - bottom;
  if (over <= 0) return 0;
  const above = menu.bottom - anchor.top + (menu.top - anchor.bottom); // the same gap, on the anchor's other side
  if (menu.top - above >= top + edge) return above;
  return Math.max(0, Math.min(over, menu.top - edge - top));
}

/** Moves the opened `menu` to where all of it shows; once, when it opens. Its parent is what it hangs under. */
export function keepMenuWhole(menu: HTMLElement, view: Pick<Window, 'innerHeight' | 'getComputedStyle'> = window): void {
  menu.style.translate = '';
  const anchor = (menu as unknown as Node).parentElement;
  if (!anchor) return;
  let top = 0;
  let bottom = view.innerHeight;
  for (let node: Node | null = anchor; node; node = node.parentElement) {
    if (!/auto|scroll|hidden|clip/.test(view.getComputedStyle(node as unknown as Element).overflowY)) continue;
    const box = node.getBoundingClientRect();
    top = Math.max(top, box.top);
    bottom = Math.min(bottom, box.bottom);
  }
  const up = liftToFit(menu.getBoundingClientRect(), anchor.getBoundingClientRect(), top, bottom);
  if (up > 0) menu.style.translate = `0 ${-up}px`; // ui-gate-ok: a measured distance, not a size of the design
}
