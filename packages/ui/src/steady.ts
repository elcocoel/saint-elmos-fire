// fire host file: the same value while it says the same thing.
//
// The tree comes again on every poll and every live frame as new objects, most of them unchanged. Drawn from new
// objects, every memoised piece of the window draws again. `keepSame` keeps the earlier object wherever the new one
// holds the same data (deeply, for plain objects and arrays; anything else by identity), and builds a new object only
// along the paths that changed, so an unchanged chat, workspace or tree stays the very same object.
import { useRef } from 'react';

const plain = (value: unknown): value is Record<string, unknown> => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
};

/** `next`, with every part equal to `prev`'s the earlier object (and `prev` itself when all of it is equal). */
export function keepSame<T>(prev: T | undefined, next: T): T {
  if (Object.is(prev, next) || prev === undefined) return next;
  if (Array.isArray(prev) && Array.isArray(next)) {
    let same = prev.length === next.length;
    const out = next.map((item, index) => {
      const kept = keepSame(prev[index], item);
      if (kept !== prev[index]) same = false;
      return kept;
    });
    return (same ? prev : out) as T;
  }
  if (plain(prev) && plain(next)) {
    const keys = Object.keys(next);
    let same = keys.length === Object.keys(prev).length;
    const out: Record<string, unknown> = {};
    for (const key of keys) {
      const kept = keepSame(prev[key], next[key]);
      if (kept !== prev[key] || !(key in prev)) same = false;
      out[key] = kept;
    }
    return (same ? prev : out) as T;
  }
  return next;
}

/** `value`, kept the same object while it holds the same data as the last one (keepSame). */
export function useSteady<T>(value: T): T {
  const last = useRef<T | undefined>(undefined);
  const kept = keepSame(last.current, value);
  last.current = kept;
  return kept;
}
