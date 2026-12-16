'use client';

import {
  useCallback,
  useRef,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  type Ref,
} from "react";

import type {
  ResizeEdge,
  SurfacePoint,
  SurfaceRect,
} from "./surface-layout-model";
import {
  advancePointerGesture,
  beginPointerGesture,
  type PointerGesture,
} from "./pointer-gesture-model";

type SurfaceStyle = CSSProperties & {
  "--se-surface-x": string;
  "--se-surface-y": string;
  "--se-surface-width": string;
  "--se-surface-height": string;
};

const EDGES: ResizeEdge[] = [
  "north",
  "east",
  "south",
  "west",
  "north-east",
  "south-east",
  "south-west",
  "north-west",
];

function keyDelta(event: KeyboardEvent, step: number): SurfacePoint | null {
  const distance = event.shiftKey ? step * 4 : step;
  switch (event.key) {
    case "ArrowLeft":
      return { x: -distance, y: 0 };
    case "ArrowRight":
      return { x: distance, y: 0 };
    case "ArrowUp":
      return { x: 0, y: -distance };
    case "ArrowDown":
      return { x: 0, y: distance };
    default:
      return null;
  }
}

function edgeLabel(edge: ResizeEdge): string {
  return edge.replace("-", " ");
}

export function InteractiveSurface({
  label,
  rect,
  onMove,
  onResize,
  children,
  className = "",
  contentClassName = "",
  chromeClassName = "",
  moveHandleContent,
  actions,
  containerRef,
  role,
  ariaModal,
  movable = true,
  resizable = true,
  interactionChrome = "floor",
  keyboardStep = 12,
  pointerStep = 1,
}: {
  label: string;
  rect: SurfaceRect;
  onMove: (delta: SurfacePoint) => void;
  onResize: (edge: ResizeEdge, delta: SurfacePoint) => void;
  children: ReactNode;
  className?: string;
  contentClassName?: string;
  chromeClassName?: string;
  moveHandleContent?: ReactNode;
  actions?: ReactNode;
  containerRef?: Ref<HTMLDivElement>;
  role?: "dialog" | "group";
  ariaModal?: boolean;
  movable?: boolean;
  resizable?: boolean;
  interactionChrome?: "floor" | "quiet";
  keyboardStep?: number;
  pointerStep?: number;
}) {
  const moveGesture = useRef<PointerGesture | null>(null);
  const resizeGesture = useRef<{ edge: ResizeEdge; gesture: PointerGesture } | null>(null);
  const style: SurfaceStyle = {
    "--se-surface-x": `${rect.x}px`,
    "--se-surface-y": `${rect.y}px`,
    "--se-surface-width": `${rect.width}px`,
    "--se-surface-height": `${rect.height}px`,
  };

  const beginMove = useCallback((event: PointerEvent<HTMLButtonElement>) => {
    const gesture = beginPointerGesture({
      pointerId: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      button: event.button,
      isPrimary: event.isPrimary,
    });
    if (!gesture) return;

    event.preventDefault();
    event.currentTarget.focus({ preventScroll: true });
    event.currentTarget.setPointerCapture(event.pointerId);
    moveGesture.current = gesture;
  }, []);

  const continueMove = useCallback(
    (event: PointerEvent<HTMLButtonElement>) => {
      const advanced = advancePointerGesture(
        moveGesture.current,
        {
          pointerId: event.pointerId,
          x: event.clientX,
          y: event.clientY,
          buttons: event.buttons,
        },
        pointerStep,
      );
      moveGesture.current = advanced.gesture;
      if (!advanced.gesture && event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
      if (advanced.delta) onMove(advanced.delta);
    },
    [onMove, pointerStep],
  );

  const endMove = useCallback((event: PointerEvent<HTMLButtonElement>) => {
    if (moveGesture.current?.pointerId !== event.pointerId) return;
    moveGesture.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  }, []);

  const beginResize = useCallback(
    (edge: ResizeEdge, event: PointerEvent<HTMLDivElement>) => {
      const gesture = beginPointerGesture({
        pointerId: event.pointerId,
        x: event.clientX,
        y: event.clientY,
        button: event.button,
        isPrimary: event.isPrimary,
      });
      if (!gesture) return;

      event.preventDefault();
      event.stopPropagation();
      event.currentTarget.setPointerCapture(event.pointerId);
      resizeGesture.current = { edge, gesture };
    },
    [],
  );

  const continueResize = useCallback(
    (event: PointerEvent<HTMLDivElement>) => {
      const active = resizeGesture.current;
      if (!active) return;
      const advanced = advancePointerGesture(
        active.gesture,
        {
          pointerId: event.pointerId,
          x: event.clientX,
          y: event.clientY,
          buttons: event.buttons,
        },
        pointerStep,
      );
      resizeGesture.current = advanced.gesture
        ? { edge: active.edge, gesture: advanced.gesture }
        : null;
      if (!advanced.gesture && event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
      if (advanced.delta) onResize(active.edge, advanced.delta);
    },
    [onResize, pointerStep],
  );

  const endResize = useCallback((event: PointerEvent<HTMLDivElement>) => {
    if (resizeGesture.current?.gesture.pointerId !== event.pointerId) return;
    resizeGesture.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  }, []);

  return (
    <div
      ref={containerRef}
      className={["se-interactive-surface", className].filter(Boolean).join(" ")}
      style={style}
      role={role ?? "group"}
      aria-label={label}
      aria-modal={ariaModal}
      tabIndex={role === "dialog" ? -1 : undefined}
      data-interaction-chrome={interactionChrome}
    >
      {movable || actions ? (
        <div
          className={[
            "se-interactive-surface__chrome",
            chromeClassName,
          ].filter(Boolean).join(" ")}
        >
          {movable ? (
            <button
              type="button"
              className="se-interactive-surface__move"
              aria-label={`Move ${label}`}
              title={`Move ${label}`}
              onPointerDown={beginMove}
              onPointerMove={continueMove}
              onPointerUp={endMove}
              onPointerCancel={endMove}
              onLostPointerCapture={endMove}
              onKeyDown={(event) => {
                const delta = keyDelta(event, keyboardStep);
                if (!delta) return;
                event.preventDefault();
                onMove(delta);
              }}
            >
              {moveHandleContent ?? (
                <span className="se-interactive-surface__grip" aria-hidden="true">
                  <i />
                  <i />
                  <i />
                </span>
              )}
            </button>
          ) : !movable && moveHandleContent ? (
            <div className="se-interactive-surface__static-title">
              {moveHandleContent}
            </div>
          ) : null}
          {actions ? (
            <div className="se-interactive-surface__actions">{actions}</div>
          ) : null}
        </div>
      ) : null}

      <div
        className={[
          "se-interactive-surface__content",
          contentClassName,
        ].filter(Boolean).join(" ")}
      >
        {children}
      </div>

      {resizable
        ? EDGES.map((edge) => (
            <div
              key={edge}
              className={`se-interactive-surface__resize se-interactive-surface__resize--${edge}`}
              role="separator"
              tabIndex={0}
              aria-label={`Resize ${label} from the ${edgeLabel(edge)} edge`}
              onPointerDown={(event) => beginResize(edge, event)}
              onPointerMove={continueResize}
              onPointerUp={endResize}
              onPointerCancel={endResize}
              onLostPointerCapture={endResize}
              onKeyDown={(event) => {
                const delta = keyDelta(event, keyboardStep);
                if (!delta) return;
                event.preventDefault();
                onResize(edge, delta);
              }}
            />
          ))
        : null}
    </div>
  );
}
