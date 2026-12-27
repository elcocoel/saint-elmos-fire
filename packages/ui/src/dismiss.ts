// fire host file: the one way out of every notice, menu and window.
//
// Every open surface registers here while it is open. Escape closes the front-most one; a press outside closes the
// front-most one, and the ones under it the press is also outside of. A surface's `inside` elements (itself, the
// button that opened it, a portalled part) never count as outside. A card that needs an answer (an agent asking
// for approval) does not register: it closes by being answered.
//
//   useDismiss(open, onClose, [panelRef, triggerRef])         // or a trigger's selector: [panelRef, '[data-x-trigger]']
//   useDismiss(open, onClose, [panelRef], { outside: false })   // a surface a press elsewhere must not close
'use client';

import { pressedAt } from './edge-tap';
import { isShortcutRecording } from './shortcuts';
import { useEffect, useRef, type RefObject } from 'react';

type Layer = {
  id: number;
  close: (how: DismissHow) => void;
  inside: () => readonly Inside[];
  outside: boolean;
  escape: boolean;
};

/** How a surface was dismissed: Escape (focus may go back to its trigger) or a press outside (it may not). */
export type DismissHow = 'escape' | 'outside';

/** What never counts as outside: an element (by ref), or a selector the pressed element sits in (a trigger). */
export type Inside = RefObject<Element | null> | string;

let stack: Layer[] = [];
let next = 1;

function contains(layer: Layer, target: Node): boolean {
  const element = target instanceof Element ? target : target.parentElement;
  return layer.inside().some((part) =>
    typeof part === 'string' ? Boolean(element?.closest(part)) : Boolean(part.current?.contains(target)));
}

function onKey(event: KeyboardEvent) {
  if (isShortcutRecording() || event.key !== 'Escape' || event.altKey || event.ctrlKey || event.metaKey
      || event.shiftKey || event.isComposing || event.keyCode === 229) return;
  // A search field with words in it takes its own Escape first (it empties itself).
  const field = event.target as { tagName?: string; type?: string; value?: string } | null;
  if (field?.tagName === 'INPUT' && field.type === 'search' && field.value) return;
  const top = [...stack].reverse().find((layer) => layer.escape);
  if (!top) return;
  event.preventDefault();
  event.stopPropagation();
  event.stopImmediatePropagation();
  top.close('escape');
}

function onPointer(event: PointerEvent) {
  const target = pressedAt(event);
  if (!target) return;
  for (const layer of [...stack].reverse()) {
    if (contains(layer, target)) return;
    if (layer.outside) layer.close('outside');
  }
}

// Listening from the moment this module loads (else from the first surface), so the stack hears Escape before any
// surface's own key handler.
let listening: Window | null = null;
function listen() {
  if (typeof window === 'undefined' || typeof window.addEventListener !== 'function' || listening === window) return;
  window.addEventListener('keydown', onKey, true);
  window.addEventListener('pointerdown', onPointer, true);
  listening = window;
}
listen();

/** True while any registered surface is open (for keys that should not act under one). */
export function dismissLayerOpen(): boolean {
  return stack.length > 0;
}

/** A mark in the order surfaces open; `dismissSince` closes the ones opened after it, front-most first. */
export function dismissMark(): number {
  return next;
}
export function dismissSince(mark: number): void {
  for (const layer of [...stack].reverse()) if (layer.id >= mark) layer.close('outside');
}

export function useDismiss(
  open: boolean,
  onClose: (how: DismissHow) => void,
  inside: readonly Inside[] = [],
  { outside = true, escape = true }: { outside?: boolean; escape?: boolean } = {},
) {
  const close = useRef(onClose);
  close.current = onClose;
  const refs = useRef(inside);
  refs.current = inside;
  useEffect(() => {
    if (!open) return;
    const layer: Layer = {
      id: next++,
      close: (how) => close.current(how),
      inside: () => refs.current,
      outside,
      escape,
    };
    stack = [...stack, layer];
    listen();
    return () => {
      stack = stack.filter((candidate) => candidate.id !== layer.id);
    };
  }, [open, outside, escape]);
}
