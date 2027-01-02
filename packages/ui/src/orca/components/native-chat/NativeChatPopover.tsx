// Fire host file: the small popover the harvested composer controls open, in
// place of Orca's Radix Popover / DropdownMenuContent (stablyai/orca @ ccd4592, MIT License, Copyright (c) 2026
// Lovecast Inc.; THIRD-PARTY-NOTICES.md). Same placement as Orca's: above its trigger
// (side top), 4px off it, kept 8px inside the window (collisionPadding 8), aligned to the trigger's start,
// centre or end; Escape and a press outside close it (the shared dismiss, @elmo/ui/dismiss).
// fire: `side: 'bottom'` opens it under its trigger instead (a picker that sits
// in a top bar), the same distances; 'top' stays the default. The panel ref is typed as a Ref, so the file
// compiles under React 18's types as well as React 19's (Fire).
// fire: it stays with its trigger wherever that goes (watch-place.ts), not only on a resize or a scroll. Before, a menu
// opened while a phone's keyboard was leaving stood where its button had been.
// fire: a width of { least } is the trigger's own, and a pop-over that holds a list names its own role (ComposerMenu.tsx).
'use client';

import { useCallback, useLayoutEffect, useRef, useState, type ReactNode, type Ref, type RefObject } from 'react';
import { menuEnd } from '../../../signs-edge';
import { createPortal } from 'react-dom';
import { touchLayout } from '@elmo/ui/client-platform';
import { useFrameLatest } from '@elmo/ui/frame-latest';
import { useDismiss } from '@elmo/ui/dismiss';
import { watchPlace } from '@elmo/ui/watch-place';
import { CornerClose, SurfaceHead } from '@elmo/ui/SurfaceHead';

export type PopoverPlace =
  | { left: number; bottom: number; width: number; maxHeight: number }
  | { left: number; top: number; width: number; maxHeight: number };
export type PopoverAlign = 'start' | 'center' | 'end';
export type PopoverSide = 'top' | 'bottom' | 'right';

/** Less room than this shows a list's title and hardly a choice. */
const LEAST_LIST = 160;

/**
 * Where a popover of `width` goes above (or, with side 'bottom', under) a trigger at `rect`, inside a window of
 * `viewport`. Exported for tests.
 */
export function popoverPlace(
  rect: { left: number; right: number; top: number; bottom?: number },
  viewport: { width: number; height: number },
  align: PopoverAlign,
  width: number,
  offset = 4,
  side: PopoverSide = 'top',
  height = 0,
): PopoverPlace {
  const gap = 8;
  if (side === 'right') {
    const left = rect.right + offset;
    const maxHeight = Math.max(0, viewport.height - 2 * gap);
    const wanted = (rect.top + (rect.bottom ?? rect.top) - height) / 2;
    const top = Math.max(gap, Math.min(wanted, viewport.height - height - gap));
    return { left, top, width: Math.max(0, Math.min(width, viewport.width - left - gap)), maxHeight };
  }
  const w = Math.min(width, viewport.width - 2 * gap);
  const wanted = align === 'start' ? rect.left : align === 'end' ? rect.right - w : (rect.left + rect.right) / 2 - w / 2;
  const left = Math.max(gap, Math.min(wanted, viewport.width - w - gap));
  const below = rect.bottom ?? rect.top;
  // As Orca's Radix flips it: no room for a list above the trigger, and more under it (the small window's bar at its top).
  const flipped = side === 'top' && rect.top - 2 * gap < LEAST_LIST && viewport.height - below > rect.top;
  if (side === 'bottom' || flipped) {
    return { left, top: below + offset, width: w, maxHeight: flipped ? Math.max(0, viewport.height - below - 2 * gap) : Math.max(LEAST_LIST, viewport.height - below - 2 * gap) };
  }
  return {
    left,
    bottom: viewport.height - rect.top + offset,
    width: w,
    maxHeight: Math.max(0, rect.top - 2 * gap),
  };
}

/** The same place: every side and size equal. */
export function samePlace(a: PopoverPlace | null, b: PopoverPlace): boolean {
  if (!a) return false;
  const x = a as Record<string, number | undefined>, y = b as Record<string, number | undefined>;
  return ['left', 'top', 'bottom', 'width', 'maxHeight'].every((k) => x[k] === y[k]);
}

/** A pop-over's width: a number; { least }, as wide as what opened it, and in a pane that leaves that less than `least`
 *  as wide as `least` where the window has room for it (keep it a constant); or null, its own, from CSS. */
export type PopoverWidth = number | Readonly<{ least: number }> | null;

// A rail menu can supply its size in CSS. The other pickers have a fixed width and grow upwards.
export function usePopoverPlace(
  open: boolean, trigger: RefObject<HTMLElement | null>, panel: RefObject<HTMLElement | null>,
  align: PopoverAlign, width: PopoverWidth, offset: number, side: PopoverSide,
) {
  const [place, setPlace] = useState<PopoverPlace | null>(null);
  const measure = useCallback(() => {
    const rect = trigger.current?.getBoundingClientRect();
    if (!rect) return;
    const size = width == null ? panel.current?.getBoundingClientRect() : null;
    const next = popoverPlace(rect, { width: side === 'bottom' ? menuEnd(rect.bottom) : window.innerWidth, height: window.innerHeight }, align,
      width !== null && typeof width === 'object' ? (window.innerWidth < width.least + 16 ? rect.width : Math.max(rect.width, width.least)) : width ?? size?.width ?? 0, offset, side, size?.height);
    setPlace(current => samePlace(current, next) ? current : next);
  }, [trigger, panel, align, width, offset, side]);
  const placeFrame = useFrameLatest(measure);
  useLayoutEffect(() => {
    const button = trigger.current;
    if (!open || !button) return;
    measure();
    const update = () => placeFrame.push(undefined);
    const watch = new ResizeObserver(update);
    // The trigger can change width after a pick, or move when the composer grows.
    watch.observe(button);
    if (button.parentElement) watch.observe(button.parentElement);
    const dock = button.closest('.se-control-dock');
    if (dock) watch.observe(dock);
    if (width == null && panel.current) watch.observe(panel.current);
    const scroll = (event: Event) => {
      if (event.target instanceof Node && event.target.contains(button)) update();
    };
    window.addEventListener('resize', update);
    window.addEventListener('scroll', scroll, true);
    // Or it moves with no resize and no scroll: carried with the chat while a phone's keyboard goes (watch-place.ts).
    const unwatch = watchPlace(button, update);
    return () => {
      unwatch();
      watch.disconnect();
      placeFrame.cancel();
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', scroll, true);
    };
  }, [open, measure, trigger, panel, width, placeFrame]);
  return place;
}

export function usePopover(
  trigger: RefObject<HTMLElement | null>,
  align: PopoverAlign,
  width: Exclude<PopoverWidth, null>,
  { offset = 4, refocus = true, side = 'top' }: { offset?: number; refocus?: boolean; side?: PopoverSide } = {},
) {
  const [open, setOpen] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  const place = usePopoverPlace(open, trigger, panel, align, width, offset, side);
  const close = useCallback(
    (focusTrigger = refocus) => {
      setOpen(false);
      if (focusTrigger) trigger.current?.focus();
    },
    [trigger, refocus],
  );
  useDismiss(open, (how) => close(how === 'escape' ? refocus : false), [panel, trigger]);
  return { open, setOpen, close, panel, place };
}

export function Popover({
  place,
  panel,
  label,
  className,
  children,
  onPointerEnter,
  onPointerLeave,
  onClose,
  title,
  icon,
  fixedSize = false,
  host,
  role = 'dialog',
}: {
  place: PopoverPlace | null;
  panel: Ref<HTMLDivElement>;
  /** Left out when `role` is 'presentation': what it holds says its own name. */
  label?: string;
  className: string;
  children: ReactNode;
  onPointerEnter?: (event: React.PointerEvent) => void;
  onPointerLeave?: (event: React.PointerEvent) => void;
  /** A pop-over without a title: its × in the corner (rule 1). */
  onClose?: () => void;
  /** A pop-over with a title: New chat's head (rule 1) in place of the corner ×. */
  title?: ReactNode;
  icon?: ReactNode;
  fixedSize?: boolean;
  /** Where it is put, for a trigger inside a dialog the browser holds above the page; else the page itself. */
  host?: Element | null;
  role?: 'dialog' | 'presentation';
}) {
  // Size the picker from its unfiltered list. Further choices and expanded lists scroll inside it.
  const fixed = fixedSize && !touchLayout();
  const [height, setHeight] = useState(0);
  const visible = !!place;
  useLayoutEffect(() => {
    const node = typeof panel === 'object' && panel?.current;
    if (!fixed || !visible || !node) return;
    setHeight(node.getBoundingClientRect().height);
  }, [fixed, visible, panel]);
  if (!place) return null;
  return createPortal(
    <div
      ref={panel}
      className={`fm-popover ${className}${onClose && !title ? ' fm-has-corner-close' : ''}`}
      role={role}
      aria-label={label}
      style={{ ...place, height: height || undefined }}
      onPointerEnter={onPointerEnter}
      onPointerLeave={onPointerLeave}
    >
      {title ? <SurfaceHead icon={icon} title={title} onClose={onClose} /> : onClose ? <CornerClose onClose={onClose} /> : null}
      {children}
    </div>,
    host ?? document.body,
  );
}
