// One update per frame from a stream of events. A pointermove, touchmove, scroll or wheel
// handler that sets state renders once per event; this keeps the latest event's value and applies it once, in the
// next animation frame. `cancel` drops a pending value (a release, a leave), so nothing stale lands after it.
// tools/check-waste.mjs accepts a handler that calls `<name>Frame.push(…)`: name the instance so.
import { useEffect, useRef } from 'react';

export type FrameLatest<T> = { push: (value: T) => void; cancel: () => void; flush: () => void };

export function frameLatest<T>(apply: (value: T) => void,
  raf: (run: () => void) => number = (run) => requestAnimationFrame(run),
  caf: (id: number) => void = (id) => cancelAnimationFrame(id)): FrameLatest<T> {
  let frame = 0;
  let held: { value: T } | null = null;
  const flush = () => {
    if (frame) caf(frame);
    frame = 0;
    const next = held;
    held = null;
    if (next) apply(next.value);
  };
  return {
    push: (value) => {
      held = { value };
      if (!frame) frame = raf(() => { frame = 0; flush(); });
    },
    cancel: () => {
      if (frame) caf(frame);
      frame = 0;
      held = null;
    },
    flush,
  };
}

/** frameLatest for a component: `apply` is always the latest render's; a pending value is dropped on unmount. */
export function useFrameLatest<T>(apply: (value: T) => void): FrameLatest<T> {
  const latest = useRef(apply);
  latest.current = apply;
  const box = useRef<FrameLatest<T>>();
  box.current ??= frameLatest<T>((value) => latest.current(value));
  useEffect(() => () => box.current?.cancel(), []);
  return box.current;
}
