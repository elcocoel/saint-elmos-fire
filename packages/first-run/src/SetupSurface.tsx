// fire: the frame alpha's setup stands in: centred over the window, sized by the person from any edge or corner, with
// Fire's own resizing surface (InteractiveSurface: eight handles, and the arrow keys on each). It stays centred, so an
// edge follows the pointer and the opposite one mirrors it. The size is the person's: kept while the page is open and
// for the next time, a window too small for it only shows it smaller. Two clicks on a handle take the usual size back.
'use client';

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { InteractiveSurface } from '@/shared/web-ui/InteractiveSurface';
import { centerSurfaceRect, type ResizeEdge, type SurfaceBounds, type SurfacePoint } from '@/shared/web-ui/surface-layout-model';
import { useFrameLatest } from '@elmo/ui/frame-latest';

export type SurfaceSize = Readonly<{ width: number; height: number }>;

/** In pixels, as the surface and the window measure. The usual size shows five apps and eight themes with nothing to
 *  scroll. The largest is three columns of both, and the downloads open; past it there is only empty space. */
export const SETUP_SIZE: SurfaceSize = { width: 1000, height: 736 };
export const SETUP_MIN: SurfaceSize = { width: 360, height: 560 };
export const SETUP_MAX: SurfaceSize = { width: 1400, height: 812 };
const SIZE_KEY = 'fire.setup.size';
/** How long a size stands before it is kept: not on every step of a drag. */
const KEEP_MS = 300;

export function readSize(): SurfaceSize | null {
  try {
    const size = JSON.parse(window.localStorage.getItem(SIZE_KEY) ?? 'null') as Partial<SurfaceSize> | null;
    return size && Number.isFinite(size.width) && Number.isFinite(size.height) ? { width: size.width!, height: size.height! } : null;
  } catch { return null; }
}

function keepSize(size: SurfaceSize | null): void {
  try {
    if (size) window.localStorage.setItem(SIZE_KEY, JSON.stringify(size));
    else window.localStorage.removeItem(SIZE_KEY);
  } catch { /* no storage: the size holds while the page is open */ }
}

/** The size a step on one edge asks for. A side the step doesn't move keeps what the person had chosen, though the
 *  window shows less of it. The panel is centred, so each step counts on both sides. */
export function grown(size: SurfaceSize, shown: SurfaceSize, edge: ResizeEdge, by: SurfacePoint): SurfaceSize {
  const across = edge.endsWith('east') ? 1 : edge.endsWith('west') ? -1 : 0;
  const down = edge.startsWith('south') ? 1 : edge.startsWith('north') ? -1 : 0;
  return { width: across ? shown.width + 2 * across * by.x : size.width, height: down ? shown.height + 2 * down * by.y : size.height };
}

const between = (value: number, least: number, most: number) => Math.round(Math.max(Math.min(least, most), Math.min(value, most)));

export function SetupSurface({ label, children }: { label: string; children: ReactNode }) {
  const at = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState<(SurfaceBounds & { left: number; top: number }) | null>(null);
  const [size, setSize] = useState<SurfaceSize>(() => readSize() ?? SETUP_SIZE);
  // The overlay's content box is the room there is: the surface stands in it, placed from the overlay's corner.
  useLayoutEffect(() => {
    const overlay = at.current?.parentElement;
    if (!overlay || typeof getComputedStyle === 'undefined') return;
    const measure = () => {
      const { paddingLeft, paddingRight, paddingTop, paddingBottom } = getComputedStyle(overlay);
      const [left, right, top, bottom] = [paddingLeft, paddingRight, paddingTop, paddingBottom].map((value) => parseFloat(value) || 0) as [number, number, number, number];
      setRoom({ left, top, width: overlay.clientWidth - left - right, height: overlay.clientHeight - top - bottom });
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const watch = new ResizeObserver(measure);
    watch.observe(overlay);
    return () => watch.disconnect();
  }, []);
  const bounds = room ?? size;
  const rect = centerSurfaceRect(size, bounds, { minWidth: SETUP_MIN.width, minHeight: SETUP_MIN.height, maxWidth: SETUP_MAX.width, maxHeight: SETUP_MAX.height });

  const now = useRef({ size, rect, bounds });
  now.current = { size, rect, bounds };
  /** While an edge is held: where the pointer is, past the limits too, so the edge is under it again on the way back. */
  const held = useRef<SurfaceSize | null>(null);
  const holding = useRef(false);
  /** Key presses faster than a frame: the next one goes on from the last, not from what is drawn. */
  const asked = useRef<SurfaceSize | null>(null);
  const sizeFrame = useFrameLatest<SurfaceSize>((want) => {
    const { bounds: most, size: was } = now.current;
    const next = {
      width: want.width === was.width ? was.width : between(want.width, SETUP_MIN.width, Math.min(SETUP_MAX.width, most.width)),
      height: want.height === was.height ? was.height : between(want.height, SETUP_MIN.height, Math.min(SETUP_MAX.height, most.height)),
    };
    if (asked.current) asked.current = next; // until it is drawn: a key in between goes on from it
    setSize(next);
  });
  useEffect(() => { asked.current = null; });
  const changed = useRef(false);
  const onResize = useCallback((edge: ResizeEdge, by: SurfacePoint) => {
    changed.current = true;
    const { size: chosen, rect: shown } = now.current;
    const from = held.current ?? asked.current;
    const next = grown(from ?? chosen, from ?? shown, edge, by);
    if (holding.current) held.current = next;
    else asked.current = next;
    sizeFrame.push(next);
  }, [sizeFrame]);
  useEffect(() => {
    if (!changed.current) return;
    const timer = setTimeout(() => { changed.current = false; keepSize(size); }, KEEP_MS);
    return () => clearTimeout(timer);
  }, [size]);
  // Closed before the pause was over: the last size is kept all the same.
  useEffect(() => () => { if (changed.current) keepSize(now.current.size); }, []);
  useEffect(() => {
    const release = () => { holding.current = false; held.current = null; };
    window.addEventListener('pointerup', release);
    window.addEventListener('pointercancel', release);
    return () => { window.removeEventListener('pointerup', release); window.removeEventListener('pointercancel', release); };
  }, []);
  const onHandle = (target: EventTarget) => !!(target as Element).closest?.('.se-interactive-surface__resize');

  return <div ref={at} className="fr-surface" data-placed={room ? '' : undefined}
    onPointerDownCapture={(event) => { if (onHandle(event.target)) holding.current = true; }}
    onDoubleClick={(event) => {
      if (!onHandle(event.target)) return;
      sizeFrame.cancel();
      changed.current = false;
      keepSize(null);
      setSize(SETUP_SIZE);
    }}>
    <InteractiveSurface label={label} role="dialog" ariaModal movable={false} interactionChrome="quiet" className="fr-surface-frame"
      rect={{ ...rect, x: rect.x + (room?.left ?? 0), y: rect.y + (room?.top ?? 0) }} onMove={() => {}} onResize={onResize}>{children}</InteractiveSurface>
  </div>;
}
