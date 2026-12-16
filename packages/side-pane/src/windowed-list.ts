'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react';

/** A long list drawn only where it can be seen, the way Orca's session history does it (estimated sizes, overscan,
 * measured rows), kept in normal flow so a list's own groups and CSS stay as they are: the items before the first
 * one drawn and after the last are spacers of their measured (or estimated) height.
 *
 * The caller renders `indexes` in order, gives each drawn item `ref={measure}` and `data-window-key={keys[index]}`,
 * puts a spacer of `gap(index)` before each and one of `after` at the end, and sets `top` on the spacer before the
 * first. Rows measured above the viewport keep the view still (the scroll moves with them). */
export type WindowedList = {
  indexes: readonly number[];
  /** Space before this drawn item: the items between it and the one drawn before it. */
  gap: (index: number) => number;
  after: number;
  measure: (element: HTMLElement | null) => void;
  scrollToIndex: (index: number) => void;
  /** The last item is drawn. */
  atEnd: boolean;
};

type Options = {
  enabled: boolean;
  keys: readonly string[];
  /** A kind per item (a group band, a row): unmeasured items take the average measured size of their kind. */
  kindOf: (index: number) => string;
  estimate: (kind: string) => number;
  overscan: number;
  scroller: RefObject<HTMLElement>;
  top: RefObject<HTMLElement>;
  /** Items kept drawn wherever they are (the selected row, an open menu, focus). */
  pinned?: readonly number[];
};

const FIRST = 30;

export function useWindowedList({ enabled, keys, kindOf, estimate, overscan, scroller, top, pinned = [] }: Options): WindowedList {
  const sizes = useRef(new Map<string, number>());
  const [measured, remeasure] = useState(0);
  const count = keys.length;
  const offsets = useMemo(() => {
    const totals = new Map<string, { sum: number; n: number }>();
    for (const [index, key] of keys.entries()) {
      const size = sizes.current.get(key);
      if (size === undefined) continue;
      const kind = kindOf(index);
      const total = totals.get(kind) ?? { sum: 0, n: 0 };
      total.sum += size;
      total.n += 1;
      totals.set(kind, total);
    }
    const fallback = new Map<string, number>();
    const guess = (index: number) => {
      const kind = kindOf(index);
      if (!fallback.has(kind)) {
        const total = totals.get(kind);
        fallback.set(kind, total ? total.sum / total.n : estimate(kind));
      }
      return fallback.get(kind)!;
    };
    const value = new Float64Array(count + 1);
    for (let index = 0; index < count; index++) value[index + 1] = value[index] + (sizes.current.get(keys[index]) ?? guess(index));
    return value;
  }, [keys, kindOf, estimate, count, measured]); // `measured`: the sizes map changed
  const positions = useMemo(() => new Map(keys.map((key, index) => [key, index])), [keys]);
  const model = useRef({ offsets, positions });
  model.current = { offsets, positions };

  // before the view is measured (the first frame), the first rows
  const [range, setRange] = useState({ first: 0, last: FIRST - 1 });
  const compute = useCallback(() => {
    const element = scroller.current;
    const start = top.current;
    if (!enabled || !element || !start) return;
    const { offsets: at } = model.current;
    const n = at.length - 1;
    const listTop = start.getBoundingClientRect().top - element.getBoundingClientRect().top + element.scrollTop;
    const viewTop = element.scrollTop - listTop;
    const viewBottom = viewTop + element.clientHeight;
    let low = 0, high = n;
    while (low < high) { const mid = (low + high) >> 1; if (at[mid + 1] <= viewTop) low = mid + 1; else high = mid; }
    let last = low;
    while (last < n - 1 && at[last + 1] < viewBottom) last++;
    const first = Math.max(0, low - overscan);
    last = Math.min(n - 1, last + overscan);
    setRange(current => current.first === first && current.last === last ? current : { first, last });
  }, [enabled, overscan, scroller, top]);

  // The view moves, or the items or their sizes change: work out the range in the next frame (once per frame, after
  // the browser's own layout, so reading the view forces none), and only re-render when it changes.
  const frame = useRef(0);
  const schedule = useCallback(() => {
    if (!frame.current && typeof requestAnimationFrame === 'function') frame.current = requestAnimationFrame(() => { frame.current = 0; compute(); });
  }, [compute]);
  useEffect(() => {
    const element = scroller.current;
    if (!enabled || !element) return;
    element.addEventListener('scroll', schedule, { passive: true });
    const resize = new ResizeObserver(schedule);
    resize.observe(element);
    return () => {
      element.removeEventListener('scroll', schedule);
      resize.disconnect();
    };
  }, [enabled, schedule, scroller]);
  useEffect(() => { if (enabled) schedule(); }, [enabled, schedule, offsets]);
  useEffect(() => () => { if (frame.current) cancelAnimationFrame(frame.current); }, []);

  // Measured rows: their border box, from the observer (no layout read); one above the view keeps the view still.
  const observer = useRef<ResizeObserver>();
  const observed = useRef(new Set<HTMLElement>());
  const pending = useRef(0);
  // rows scrolled out of the window leave the DOM: stop observing them, so nothing holds them
  useEffect(() => {
    for (const node of observed.current) {
      if (node.isConnected) continue;
      observer.current?.unobserve(node);
      observed.current.delete(node);
    }
  });
  useEffect(() => () => {
    observer.current?.disconnect();
    observed.current.clear();
    if (pending.current) cancelAnimationFrame(pending.current);
  }, []);
  const measure = useCallback((node: HTMLElement | null) => {
    if (!node) return;
    observer.current ??= new ResizeObserver(entries => {
      let changed = false;
      let shift = 0;
      const element = scroller.current;
      const start = top.current;
      const viewTop = element && start
        ? element.scrollTop - (start.getBoundingClientRect().top - element.getBoundingClientRect().top + element.scrollTop) : 0;
      const { offsets: at, positions: place } = model.current;
      for (const entry of entries) {
        const target = entry.target as HTMLElement;
        if (!target.isConnected) { observer.current?.unobserve(target); observed.current.delete(target); continue; }
        const key = target.dataset.windowKey;
        if (!key) continue;
        const size = entry.borderBoxSize?.[0]?.blockSize ?? target.getBoundingClientRect().height;
        const index = place.get(key) ?? -1;
        const before = sizes.current.get(key) ?? (index >= 0 ? at[index + 1] - at[index] : size);
        if (Math.abs(size - before) < 0.5 && sizes.current.has(key)) continue;
        sizes.current.set(key, size);
        changed = true;
        if (index >= 0 && at[index] < viewTop) shift += size - before;
      }
      if (element && shift) element.scrollTop += shift;
      if (changed && !pending.current) {
        pending.current = requestAnimationFrame(() => { pending.current = 0; remeasure(value => value + 1); });
      }
    });
    observer.current.observe(node);
    observed.current.add(node);
  }, [scroller, top]);

  const first = Math.min(range.first, Math.max(0, count - 1));
  const last = Math.min(range.last, count - 1);
  const indexes = useMemo(() => {
    if (!enabled || !count) return [];
    const drawn = new Set<number>();
    for (let index = first; index <= last; index++) drawn.add(index);
    for (const index of pinned) if (index >= 0 && index < count) drawn.add(index);
    return [...drawn].sort((a, b) => a - b);
  }, [enabled, count, first, last, pinned.join(',')]); // the pinned list, by value
  const previous = useMemo(() => new Map(indexes.map((index, at) => [index, at ? indexes[at - 1] : -1])), [indexes]);
  const gap = useCallback((index: number) => {
    const before = previous.get(index) ?? -1;
    return offsets[index] - offsets[before + 1];
  }, [offsets, previous]);
  const scrollToIndex = useCallback((index: number) => {
    const element = scroller.current;
    const start = top.current;
    if (!element || !start || index < 0 || index >= count) return;
    const listTop = start.getBoundingClientRect().top - element.getBoundingClientRect().top + element.scrollTop;
    const itemTop = listTop + offsets[index];
    const itemBottom = listTop + offsets[index + 1];
    if (itemTop < element.scrollTop) element.scrollTop = itemTop;
    else if (itemBottom > element.scrollTop + element.clientHeight) element.scrollTop = itemBottom - element.clientHeight;
    compute();
  }, [compute, count, offsets, scroller, top]);
  const end = indexes.at(-1) ?? -1;
  return { indexes, gap, after: count ? offsets[count] - offsets[end + 1] : 0, measure, scrollToIndex, atEnd: end >= count - 1 };
}
