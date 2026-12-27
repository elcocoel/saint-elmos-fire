// An edge a finger drags is grabbed across 44 points (--size-touch), so it lies over the controls beside it. A drag is
// the edge's; a tap that goes nowhere belongs to what the user sees there, so it is passed on to the control under it.
// A mouse grabs the narrow edge itself and never gets here. The page's edge (BotGroupSurface), the panel's and the
// tools' (panel-width), the line between two panes (TabGroupSplitNodeTree), the one between two parts of a layout
// (layout's sash.tsx) and the one above the list of commits (ChangeHistory) all use this.

/** How far a finger may wander and still be tapping. */
const SLOP = 8;

const CONTROLS = 'button, a[href], input, textarea, select, summary, label, [role="button"], [role="tab"], [role="menuitem"], [role="checkbox"], [role="switch"], [contenteditable="true"]';

/** The edges themselves: the sashes of the shell, the pages and the layouts, the line between two panes, the one above
 *  the list of commits. */
const EDGES = '.fm-sash, .tab-group-split-resize-handle, .fm-history-sash';

type Point = Readonly<{ clientX: number; clientY: number }>;
type Press = Point & Readonly<{ pointerType: string; pointerId: number }>;

/** The control shown at a point, with the edge itself looked through; null when what shows there is not one. */
function controlUnder(edge: Element, at: Point): HTMLElement | null {
  const shown = edge.ownerDocument.elementsFromPoint(at.clientX, at.clientY).find((element) => !edge.contains(element));
  const control = shown?.closest<HTMLElement>(CONTROLS) ?? null;
  return control?.matches(':disabled, [aria-disabled="true"]') ? null : control;
}

/** What a press means: the element under the finger, or, when an edge lies over it, the control the edge passes a tap on
 *  to. An open menu asks this before it calls a press outside (dismiss.ts). */
export function pressedAt(event: PointerEvent): Node | null {
  const target = event.target as Node | null;
  const edge = event.pointerType === 'mouse' || !(target instanceof Element) ? null : target.closest(EDGES);
  return (edge && controlUnder(edge, event)) ?? target;
}

/** The browser's own click of the same tap still comes, and WebKit may aim it at the control: one tap, one press. */
function swallowOwnClick(at: Point): void {
  const stop = (event: MouseEvent) => {
    if (!event.isTrusted) return;
    done();
    if (Math.hypot(event.clientX - at.clientX, event.clientY - at.clientY) > SLOP) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  const next = (event: Event) => { if (event.isTrusted) done(); };
  const done = () => { clearTimeout(timer); window.removeEventListener('click', stop, true); window.removeEventListener('pointerdown', next, true); };
  const timer = setTimeout(done, 700);
  window.addEventListener('click', stop, true);
  window.addEventListener('pointerdown', next, true);
}

function press(control: HTMLElement, at: Press): void {
  const where = { bubbles: true, cancelable: true, composed: true, view: window, clientX: at.clientX, clientY: at.clientY, button: 0 };
  const pointer = { ...where, pointerType: at.pointerType, pointerId: at.pointerId, isPrimary: true };
  control.dispatchEvent(new PointerEvent('pointerdown', { ...pointer, buttons: 1 }));
  control.dispatchEvent(new MouseEvent('mousedown', { ...where, buttons: 1, detail: 1 }));
  if (control.matches('input, textarea, select, [contenteditable="true"]')) control.focus();
  control.dispatchEvent(new PointerEvent('pointerup', pointer));
  control.dispatchEvent(new MouseEvent('mouseup', { ...where, detail: 1 }));
  control.dispatchEvent(new MouseEvent('click', { ...where, detail: 1 }));
}

export type EdgeTap = Readonly<{
  /** The pointer has left the spot it pressed: from here on it drags the edge. A mouse drags from its first move. */
  dragging: (at: Point) => boolean;
  /** The pointer lifted: a tap goes to the control under the edge. True when one took it. */
  pass: (at: Press) => boolean;
}>;

/** One press on an edge, from its pointerdown. */
export function edgeTap(edge: Element, down: Press): EdgeTap {
  let dragged = down.pointerType === 'mouse' || !down.pointerType;
  const dragging = (at: Point) => (dragged ||= Math.hypot(at.clientX - down.clientX, at.clientY - down.clientY) > SLOP);
  return {
    dragging,
    pass: (at) => {
      if (dragging(at)) return false;
      const control = controlUnder(edge, at);
      if (!control) return false;
      press(control, at);
      swallowOwnClick(at);
      return true;
    },
  };
}
