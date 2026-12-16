// Fire host file: the lifecycle's one-line notice ("Closed …", Orca's hints, errors).
//
// The bug it fixes: the toast's 5 s timer lived in an effect keyed on its `onDone` callback, an inline arrow
// the provider made anew on every render. The floor re-renders every few seconds (the tree, the voice VM), so
// the timer restarted forever and the line never left; it sat over the composer with no way to dismiss it.
// Here the timer belongs to the line itself (its key), so re-renders don't touch it. Like Orca's toasts it
// goes by itself, and its close button takes it away sooner.
import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';

/** How long a line stays: Orca's toasts are sonner's, whose default is 4 s (Orca sets no duration). */
export const TOAST_MS = 4000;

/** The gap between the line and the dock's top edge (--space-2). */
export const TOAST_GAP_PX = 8;

/**
 * Where the line sits: just above the control dock, centred on it, so it covers no control (Orca's own corner,
 * bottom right, is where Fire's orb and voice controls are). With no dock on screen, the stylesheet's place.
 */
export function toastPlacement(dock: { top: number; centre: number } | null, viewportHeight: number): CSSProperties | null {
  if (!dock || !(dock.top > 0) || dock.top > viewportHeight) return null;
  return { left: `${Math.round(dock.centre)}px`, bottom: `${Math.round(viewportHeight - dock.top + TOAST_GAP_PX)}px` };
}

export type ToastLine = { text: string; key: number };

export function useToastLine(ms = TOAST_MS): {
  line: ToastLine | null;
  say: (text: string) => void;
  dismiss: () => void;
} {
  const [line, setLine] = useState<ToastLine | null>(null);
  const next = useRef(0);
  const say = useCallback((text: string) => {
    next.current += 1;
    setLine({ text, key: next.current });
  }, []);
  const dismiss = useCallback(() => setLine(null), []);
  const key = line?.key;
  useEffect(() => {
    if (key === undefined) return;
    const timer = setTimeout(() => setLine((now) => (now?.key === key ? null : now)), ms);
    return () => clearTimeout(timer);
  }, [key, ms]);
  return { line, say, dismiss };
}
