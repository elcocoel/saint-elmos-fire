'use client';

import { useRef, useState, type MouseEvent, type PointerEvent, type RefObject } from 'react';
import { edgeTap, type EdgeTap } from '@elmo/ui/edge-tap';
import { fingerEdge } from '@elmo/ui/finger-hold';

type SizeKey = 'panel-width' | 'panel-height' | 'tools-width';
type Sizes = Partial<Record<SizeKey, string>>;
type Axis = 'row' | 'column';
type Side = 'start' | 'end';

const SIZE_KEYS: SizeKey[] = ['panel-width', 'panel-height', 'tools-width'];
const property = (key: SizeKey) => `--fm-${key}` as const;

function readSizes(): Sizes {
  const sizes: Sizes = {};
  try {
    for (const key of SIZE_KEYS) {
      const stored = window.localStorage.getItem(`fire.${key}`);
      const size = Number(stored);
      // Orca caps restored right widths at 4000. The live maximum follows the viewport in CSS.
      if (stored?.trim() && Number.isFinite(size) && size >= 0) {
        sizes[key] = `${key === 'tools-width' ? Math.min(4000, size) : size}px`;
      }
    }
  } catch {
    // A browser without storage starts at the layout's defaults.
  }
  return sizes;
}

function keep(key: SizeKey, size: number | undefined) {
  try {
    if (size === undefined) window.localStorage.removeItem(`fire.${key}`);
    else window.localStorage.setItem(`fire.${key}`, String(size));
  } catch {
    // A browser without storage keeps the choice until the page closes.
  }
}

type Drag = {
  pointerId: number;
  handle: HTMLElement;
  coordinate: number;
  from: number;
  moved: boolean;
  /** A finger's tap goes to the control under the edge (edge-tap.ts). */
  tap: EdgeTap;
  /** A finger on the edge holds the page as a lifted thing does (finger-hold's fingerEdge); this gives it back. */
  finger: () => void;
  /** The elements holding the held size, cleared on release. */
  holders: HTMLElement[];
};

/** What a held sash writes on the elements that read its size: the shell's own clamp with the held size in it (shell.css
 * --fm-panel and --fm-panel-height-track). The tools frame clamps for itself. */
export const HELD: Record<SizeKey, (size: string) => string> = {
  'panel-width': (size) => `clamp(var(--fm-panel-lo), ${size}, var(--fm-panel-hi))`,
  'panel-height': (size) => `clamp(var(--fm-panel-height-lo), ${size}, var(--fm-panel-height-hi))`,
  'tools-width': (size) => size,
};
const heldProperty = (key: SizeKey) => `--fm-${key}-held` as const;

/** The elements that read a held size: the grid holding the panel's track, the panel's contents (they keep the panel's
 * width while it folds), or the tools frame. */
function holdersOf(key: SizeKey, handle: HTMLElement): HTMLElement[] {
  const parent = handle.parentElement;
  if (!parent) return [];
  if (key !== 'panel-width') return [parent];
  const panel = parent.querySelector<HTMLElement>(':scope > .fm-sidebar');
  return [parent, ...(panel ? [...panel.children] as HTMLElement[] : [])];
}

/** Sash drafts never render the chat. While a sash is held its size is written only on the elements that read it: a
 * size set on the shell is inherited by every element, so each move would restyle the whole window (21 ms a move in
 * WebKit with a long chat open). A frame after the release the size is kept on the shell as before, and CSS fits
 * the saved choice to the available space. */
export function usePanelSize(shell: RefObject<HTMLElement | null>) {
  const [sizes, setSizes] = useState(readSizes);
  const drag = useRef<Drag | null>(null);
  const passed = useRef(false);
  const style: Partial<Record<`--fm-${SizeKey}`, string>> = {};
  for (const key of SIZE_KEYS) style[property(key)] = sizes[key];

  function write(key: SizeKey, value: string | undefined) {
    if (value === undefined) shell.current?.style.removeProperty(property(key));
    else shell.current?.style.setProperty(property(key), value);
  }

  function commit(key: SizeKey, size: number | undefined) {
    const value = size === undefined ? undefined : `${size}px`;
    write(key, value);
    setSizes((previous) => ({ ...previous, [key]: value }));
    keep(key, size);
  }

  function sash(key: SizeKey, axis: Axis, side: Side, scale = 1) {
    const coordinateOf = (e: PointerEvent<HTMLElement>) => axis === 'row' ? e.clientX : e.clientY;
    const sizeOf = (handle: HTMLElement) => {
      const parent = handle.parentElement;
      const panel = key === 'tools-width' ? parent : parent?.querySelector(':scope > .fm-sidebar');
      const bounds = panel?.getBoundingClientRect();
      return axis === 'row' ? bounds?.width : bounds?.height;
    };
    const hold = (held: Drag, size: string) => {
      const value = HELD[key](size);
      // the panel's contents are read again each move: a panel that changes view mid-drag follows too
      held.holders = holdersOf(key, held.handle);
      for (const holder of held.holders) holder.style.setProperty(heldProperty(key), value);
    };
    const release = (held: Drag) => {
      for (const holder of held.holders) holder.style.removeProperty(heldProperty(key));
      held.holders = [];
    };
    const active = (e: PointerEvent<HTMLElement>) =>
      drag.current?.pointerId === e.pointerId && drag.current.handle === e.currentTarget ? drag.current : null;
    const finish = (e: PointerEvent<HTMLElement>, save: boolean) => {
      const held = active(e);
      if (!held) return;
      drag.current = null;
      held.finger();
      const size = held.moved && save ? sizeOf(held.handle) : undefined;
      held.handle.removeAttribute('data-dragging');
      if (size === undefined) {
        release(held);
        shell.current?.removeAttribute('data-sizing');
        passed.current = save && held.tap.pass(e);
        return;
      }
      // Let go: the size is stored, the panel stays at it (rounded as it is kept), and what waited for the release (the
      // composer's fit) runs in this frame. The size moves to the shell a frame later, so the window's one restyle does
      // not share a frame with it; the track's value is the same before and after, so the fold transition stays still.
      const kept = Math.round(size);
      keep(key, kept);
      hold(held, `${kept}px`);
      shell.current?.removeAttribute('data-sizing');
      requestAnimationFrame(() => requestAnimationFrame(() => {
        commit(key, kept);
        if (!drag.current) release(held); // a new drag already holds the same elements
      }));
    };

    return {
      onPointerDown: (e: PointerEvent<HTMLElement>) => {
        if (e.button !== 0 || drag.current) return;
        const from = sizeOf(e.currentTarget);
        if (from === undefined) return;
        e.preventDefault();
        passed.current = false;
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = { pointerId: e.pointerId, handle: e.currentTarget, coordinate: coordinateOf(e), from, moved: false, holders: [],
          tap: edgeTap(e.currentTarget, e), finger: fingerEdge(e) };
        e.currentTarget.setAttribute('data-dragging', '');
        shell.current?.setAttribute('data-sizing', axis);
      },
      onPointerMove: (e: PointerEvent<HTMLElement>) => {
        const held = active(e);
        if (!held || !held.tap.dragging(e)) return;
        const delta = coordinateOf(e) - held.coordinate;
        if (!delta && !held.moved) return;
        held.moved = true;
        // a few elements restyled; the browser lays out once a frame however many moves arrive
        hold(held, `${held.from + delta * scale * (side === 'end' ? -1 : 1)}px`);
      },
      onPointerUp: (e: PointerEvent<HTMLElement>) => finish(e, true),
      onPointerCancel: (e: PointerEvent<HTMLElement>) => finish(e, false),
      onLostPointerCapture: (e: PointerEvent<HTMLElement>) => finish(e, false),
      // Fire already offered reset on the side panel. Orca's tools edge is drag-only.
      onDoubleClick: key === 'tools-width' ? undefined : (e: MouseEvent<HTMLElement>) => {
        if (passed.current) return; // two taps on a control under the edge
        shell.current?.setAttribute('data-sizing', axis);
        commit(key, undefined);
        sizeOf(e.currentTarget); // Apply the reset before restoring the fold transition.
        shell.current?.removeAttribute('data-sizing');
      },
    };
  }

  /** The kept size in px, or undefined for the layout's usual one. */
  const size = (key: SizeKey) => {
    const value = sizes[key];
    return value === undefined ? undefined : Number.parseFloat(value);
  };

  return { style, sash, size, commit };
}
