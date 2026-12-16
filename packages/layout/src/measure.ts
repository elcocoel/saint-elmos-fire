// fire (new): each shown node's length on screen, read from the page's grids, for layout.read.
import type { Layout, LayoutNode } from './schema';

/** Each shown node's length on screen in px (its track in its row or column). */
export function measure(layout: Layout): Map<string, number> {
  const out = new Map<string, number>();
  if (typeof document === 'undefined') return out;
  const walk = (node: LayoutNode) => {
    if (node.type === 'block' || node.hidden) return;
    const element = document.querySelector<HTMLElement>(`[data-layout-node="${node.id}"]`);
    const shown = node.children.filter((child) => !child.hidden);
    if (element && node.type !== 'stack') {
      const style = getComputedStyle(element);
      const tracks = (node.type === 'row' ? style.gridTemplateColumns : style.gridTemplateRows).trim().split(/\s+/).map((t) => Number.parseFloat(t));
      if (tracks.length === shown.length) shown.forEach((child, i) => { if (Number.isFinite(tracks[i])) out.set(child.id, Math.round(tracks[i]!)); });
    }
    shown.forEach(walk);
  };
  walk(layout);
  return out;
}


/** A shown node's box on screen in px, from the top left corner of the window's root node: its grid
 *  track in its row or column, or the whole of its stack. Null when it isn't drawn. */
export function boxOf(layout: Layout, id: string): { x: number; y: number; w: number; h: number } | null {
  if (typeof document === 'undefined') return null;
  const root = document.querySelector<HTMLElement>(`[data-layout-node="${layout.id}"]`);
  if (!root) return null;
  const origin = root.getBoundingClientRect();
  const own = document.querySelector<HTMLElement>(`[data-layout-node="${id}"]`);
  const relative = (r: DOMRect) => ({ x: Math.round(r.left - origin.left), y: Math.round(r.top - origin.top), w: Math.round(r.width), h: Math.round(r.height) });
  if (own) return relative(own.getBoundingClientRect());
  let found: { node: LayoutNode; parent: LayoutNode | null } | null = null;
  const walk = (node: LayoutNode, parent: LayoutNode | null) => {
    if (found) return;
    if (node.id === id) { found = { node, parent }; return; }
    if (node.type !== 'block') node.children.forEach((child) => walk(child, node));
  };
  walk(layout, null);
  const at = found as { node: LayoutNode; parent: LayoutNode | null } | null;
  if (!at?.parent || at.node.hidden || at.parent.type === 'block') return null;
  const holder = document.querySelector<HTMLElement>(`[data-layout-node="${at.parent.id}"]`);
  if (!holder) return null;
  const box = relative(holder.getBoundingClientRect());
  if (at.parent.type === 'stack') return box;
  const shown = at.parent.children.filter((child) => !child.hidden);
  const index = shown.findIndex((child) => child.id === id);
  const style = getComputedStyle(holder);
  const tracks = (at.parent.type === 'row' ? style.gridTemplateColumns : style.gridTemplateRows).trim().split(/\s+/).map((t) => Number.parseFloat(t));
  if (index < 0 || tracks.length !== shown.length || tracks.some((t) => !Number.isFinite(t))) return box;
  const start = tracks.slice(0, index).reduce((sum, t) => sum + t, 0);
  const length = tracks[index]!;
  return at.parent.type === 'row'
    ? { ...box, x: Math.round(box.x + start), w: Math.round(length) }
    : { ...box, y: Math.round(box.y + start), h: Math.round(length) };
}
