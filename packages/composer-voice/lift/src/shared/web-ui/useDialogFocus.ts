'use client';

import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type RefObject,
} from "react";

import { useDismiss } from "@elmo/ui/dismiss";

import { dialogFocusTarget } from "./dialog-focus-model";

const FOCUSABLE = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "[tabindex]:not([tabindex='-1'])",
].join(",");

/** Shared lifecycle for every modal surface: portal readiness, Escape,
 * contained Tab order, initial focus, and focus restoration. */
export function useDialogFocus(
  onDismiss: () => void,
  initialFocusRef?: RefObject<HTMLElement | null>,
  selectInitialFocus = false,
) {
  const frameRef = useRef<HTMLDivElement | null>(null);
  const dismissRef = useRef(onDismiss);
  const [portalReady, setPortalReady] = useState(false);
  dismissRef.current = onDismiss;

  useEffect(() => setPortalReady(true), []);

  useEffect(() => {
    if (!portalReady) return;
    const previous = document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null;
    const target = initialFocusRef?.current ?? frameRef.current;
    target?.focus({ preventScroll: true });
    if (
      selectInitialFocus
      && (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement)
    ) {
      target.select();
    }
    return () => {
      previous?.focus({ preventScroll: true });
    };
  }, [initialFocusRef, portalReady, selectInitialFocus]);
  // Escape closes the front-most surface, through the one stack every notice, menu and window shares; a press on
  // the backdrop is the surface's own.
  useDismiss(portalReady, () => dismissRef.current(), [frameRef], { outside: false });

  const trapFocus = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Tab" || !frameRef.current) return;
    const focusable = Array.from(
      frameRef.current.querySelectorAll<HTMLElement>(FOCUSABLE),
    ).filter((element) => !element.hasAttribute("disabled") && element.tabIndex >= 0);
    if (focusable.length === 0) {
      event.preventDefault();
      frameRef.current.focus({ preventScroll: true });
      return;
    }
    const currentIndex = focusable.indexOf(
      document.activeElement instanceof HTMLElement ? document.activeElement : focusable[0],
    );
    const targetIndex = dialogFocusTarget(currentIndex, focusable.length, event.shiftKey);
    if (targetIndex === null) return;
    event.preventDefault();
    focusable[targetIndex]?.focus({ preventScroll: true });
  };

  return { frameRef, portalReady, trapFocus };
}
