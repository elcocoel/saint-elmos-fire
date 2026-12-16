// Fire host file: the small popover the harvested composer controls open, in
// place of Orca's Radix Popover / DropdownMenuContent (stablyai/orca @ ccd4592, MIT License, Copyright (c) 2026
// Lovecast Inc.; THIRD-PARTY-NOTICES.md). Same placement as Orca's: above its trigger
// (side top), 4px off it, kept 8px inside the window (collisionPadding 8), aligned to the trigger's start,
// centre or end; Escape and a press outside close it (the shared dismiss, @elmo/ui/dismiss).
// fire: `side: 'bottom'` opens it under its trigger instead (a picker that sits
// in a top bar), the same distances; 'top' stays the default. The panel ref is typed as a Ref, so the file
// compiles under React 18's types as well as React 19's (Fire).
'use client';

import { useCallback, useLayoutEffect, useRef, useState, type ReactNode, type Ref, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { useDismiss } from '@elmo/ui/dismiss';
import { CornerClose, SurfaceHead } from '@elmo/ui/SurfaceHead';

export type PopoverPlace =
  | { left: number; bottom: number; width: number; maxHeight: number }
  | { left: number; top: number; width: number; maxHeight: number };
export type PopoverAlign = 'start' | 'center' | 'end';
export type PopoverSide = 'top' | 'bottom';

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
): PopoverPlace {
  const gap = 8;
  const w = Math.min(width, viewport.width - 2 * gap);
  const wanted = align === 'start' ? rect.left : align === 'end' ? rect.right - w : (rect.left + rect.right) / 2 - w / 2;
  const left = Math.max(gap, Math.min(wanted, viewport.width - w - gap));
  if (side === 'bottom') {
    const below = rect.bottom ?? rect.top;
    return { left, top: below + offset, width: w, maxHeight: Math.max(160, viewport.height - below - 2 * gap) };
  }
  return {
    left,
    bottom: viewport.height - rect.top + offset,
    width: w,
    maxHeight: Math.max(160, rect.top - 2 * gap),
  };
}

/** The same place: every side and size equal. */
export function samePlace(a: PopoverPlace | null, b: PopoverPlace): boolean {
  if (!a) return false;
  const x = a as Record<string, number | undefined>, y = b as Record<string, number | undefined>;
  return ['left', 'top', 'bottom', 'width', 'maxHeight'].every((k) => x[k] === y[k]);
}

export function usePopover(
  trigger: RefObject<HTMLElement | null>,
  align: PopoverAlign,
  width: number,
  { offset = 4, refocus = true, side = 'top' }: { offset?: number; refocus?: boolean; side?: PopoverSide } = {},
) {
  const [open, setOpen] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<PopoverPlace | null>(null);
  const measure = useCallback(() => {
    const rect = trigger.current?.getBoundingClientRect();
    if (!rect) return;
    const next = popoverPlace(rect, { width: window.innerWidth, height: window.innerHeight }, align, width, offset, side);
    // any scroll in the window measures again; the popover renders only when its place moved
    setPlace((current) => samePlace(current, next) ? current : next);
  }, [trigger, align, width, offset, side]);
  useLayoutEffect(() => {
    if (!open) return;
    measure();
    window.addEventListener('resize', measure);
    window.addEventListener('scroll', measure, true);
    return () => {
      window.removeEventListener('resize', measure);
      window.removeEventListener('scroll', measure, true);
    };
  }, [open, measure]);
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
}: {
  place: PopoverPlace | null;
  panel: Ref<HTMLDivElement>;
  label: string;
  className: string;
  children: ReactNode;
  onPointerEnter?: (event: React.PointerEvent) => void;
  onPointerLeave?: (event: React.PointerEvent) => void;
  /** A pop-over without a title: its × in the corner (rule 1). */
  onClose?: () => void;
  /** A pop-over with a title: New chat's head (rule 1) in place of the corner ×. */
  title?: ReactNode;
  icon?: ReactNode;
}) {
  if (!place) return null;
  return createPortal(
    <div
      ref={panel}
      className={`fm-popover ${className}${onClose && !title ? ' fm-has-corner-close' : ''}`}
      role="dialog"
      aria-label={label}
      style={'top' in place
        ? { left: place.left, top: place.top, width: place.width, maxHeight: place.maxHeight }
        : { left: place.left, bottom: place.bottom, width: place.width, maxHeight: place.maxHeight }}
      onPointerEnter={onPointerEnter}
      onPointerLeave={onPointerLeave}
    >
      {title ? <SurfaceHead icon={icon} title={title} onClose={onClose} /> : onClose ? <CornerClose onClose={onClose} /> : null}
      {children}
    </div>,
    document.body,
  );
}
