'use client';

import { useCallback, useEffect, useRef, useState } from "react";

import {
  DEFAULT_SURFACE_GRID,
  resizeBoundaryHeight,
  resizeBoundaryWidth,
  restoreBoundaryHeight,
  restoreBoundaryWidth,
} from "./surface-layout-model";

type Edge = "left" | "right";
type VerticalEdge = "top" | "bottom";

export function useResizableWidth({
  initial,
  min,
  max,
  edge,
  storageKey,
  step = DEFAULT_SURFACE_GRID.x,
}: {
  initial: number;
  min: number;
  max: number;
  edge: Edge;
  storageKey?: string;
  step?: number;
}) {
  const [width, setWidth] = useState(() =>
    restoreBoundaryWidth(null, initial, { min, max, step }),
  );

  useEffect(() => {
    if (!storageKey) return;
    setWidth(
      restoreBoundaryWidth(window.localStorage.getItem(storageKey), initial, {
        min,
        max,
        step,
      }),
    );
  }, [initial, max, min, step, storageKey]);

  useEffect(() => {
    if (!storageKey) return;
    window.localStorage.setItem(storageKey, String(width));
  }, [storageKey, width]);

  const onResize = useCallback(
    (deltaX: number) => {
      setWidth((current) =>
        resizeBoundaryWidth(current, deltaX, { min, max, edge, step }),
      );
    },
    [edge, max, min, step],
  );

  return { width, onResize };
}

export function useResizableHeight({
  initial,
  min,
  max,
  edge,
  storageKey,
  step = DEFAULT_SURFACE_GRID.y,
}: {
  initial: number;
  min: number;
  max: number;
  edge: VerticalEdge;
  storageKey?: string;
  step?: number;
}) {
  const [height, setHeight] = useState(() =>
    restoreBoundaryHeight(null, initial, { min, max, step }),
  );

  useEffect(() => {
    if (!storageKey) return;
    setHeight(
      restoreBoundaryHeight(window.localStorage.getItem(storageKey), initial, {
        min,
        max,
        step,
      }),
    );
  }, [initial, max, min, step, storageKey]);

  useEffect(() => {
    if (!storageKey) return;
    window.localStorage.setItem(storageKey, String(height));
  }, [height, storageKey]);

  const onResize = useCallback(
    (deltaY: number) => {
      setHeight((current) =>
        resizeBoundaryHeight(current, deltaY, { min, max, edge, step }),
      );
    },
    [edge, max, min, step],
  );

  return { height, onResize };
}

export function ResizeHandle({
  onResize,
  className = "",
  ariaLabel = "Resize panel",
  axis = "x",
  step = axis === "x" ? DEFAULT_SURFACE_GRID.x : DEFAULT_SURFACE_GRID.y,
}: {
  onResize: (delta: number) => void;
  className?: string;
  ariaLabel?: string;
  axis?: "x" | "y";
  step?: number;
}) {
  const lastPosition = useRef<number | null>(null);
  const remainder = useRef(0);

  const onPointerDown = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.currentTarget.focus({ preventScroll: true });
    event.currentTarget.setPointerCapture(event.pointerId);
    lastPosition.current = axis === "x" ? event.clientX : event.clientY;
    remainder.current = 0;
  }, [axis]);

  const onPointerMove = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      if (lastPosition.current === null) return;
      const position = axis === "x" ? event.clientX : event.clientY;
      const pending = position - lastPosition.current + remainder.current;
      const consumed = Math.trunc(pending / step) * step;
      remainder.current = pending - consumed;
      lastPosition.current = position;
      if (consumed !== 0) onResize(consumed);
    },
    [axis, onResize, step],
  );

  const end = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    lastPosition.current = null;
    remainder.current = 0;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  }, []);

  const onKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      const previousKey = axis === "x" ? "ArrowLeft" : "ArrowUp";
      const nextKey = axis === "x" ? "ArrowRight" : "ArrowDown";
      if (event.key === previousKey) {
        event.preventDefault();
        onResize(-step);
      } else if (event.key === nextKey) {
        event.preventDefault();
        onResize(step);
      }
    },
    [axis, onResize, step],
  );

  return (
    <div
      role="separator"
      aria-orientation={axis === "x" ? "vertical" : "horizontal"}
      aria-label={ariaLabel}
      tabIndex={0}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={end}
      onPointerCancel={end}
      onLostPointerCapture={end}
      onKeyDown={onKeyDown}
      className={["se-resize-handle", `se-resize-handle--${axis}`, className]
        .filter(Boolean)
        .join(" ")}
    >
      <span className="se-resize-handle__target" aria-hidden="true" />
    </div>
  );
}
