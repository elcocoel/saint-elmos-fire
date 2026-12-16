'use client';

import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";

import { DismissControl } from "./DismissControl";
import { InteractiveSurface } from "./InteractiveSurface";
import {
  DEFAULT_SURFACE_GRID,
  centerSurfaceRect,
  moveSurfaceRect,
  resizeSurfaceRect,
  type SurfaceBounds,
  type SurfaceConstraints,
} from "./surface-layout-model";
import { usePersistentSurfaceLayout } from "./use-persistent-surface-layout";
import { useDialogFocus } from "./useDialogFocus";

const DEFAULT_BOUNDS: SurfaceBounds = { width: 1280, height: 800 };

function useSurfaceBounds(portalTarget: HTMLElement | null): SurfaceBounds {
  const [bounds, setBounds] = useState(DEFAULT_BOUNDS);
  useEffect(() => {
    const read = () => {
      const rect = portalTarget?.getBoundingClientRect();
      setBounds({
        width: Math.max(1, rect?.width ?? window.innerWidth),
        height: Math.max(1, rect?.height ?? window.innerHeight),
      });
    };
    read();
    if (portalTarget && typeof ResizeObserver !== "undefined") {
      const observer = new ResizeObserver(read);
      observer.observe(portalTarget);
      return () => observer.disconnect();
    }
    window.addEventListener("resize", read);
    return () => window.removeEventListener("resize", read);
  }, [portalTarget]);
  return bounds;
}

export function FloatingSurface({
  surfaceId,
  title,
  initialSize,
  constraints,
  onDismiss,
  children,
  layerClassName = "",
  className = "",
  bodyClassName = "",
  initialFocusRef,
  selectInitialFocus = false,
  dismissOnBackdrop = true,
  dismissible = true,
  mode = "floating",
  portalTarget = null,
  modal = true,
  centerOnOpen = false,
}: {
  /** Recenter on each mount, preserving saved size and subsequent manual placement. */
  centerOnOpen?: boolean;
  surfaceId: string;
  title: string;
  initialSize: { width: number; height: number };
  constraints: SurfaceConstraints;
  onDismiss: () => void;
  children: ReactNode;
  layerClassName?: string;
  className?: string;
  bodyClassName?: string;
  initialFocusRef?: RefObject<HTMLElement | null>;
  selectInitialFocus?: boolean;
  dismissOnBackdrop?: boolean;
  dismissible?: boolean;
  /** A fixed ritual blocks its origin and cannot be dragged or resized. */
  mode?: "floating" | "blocking";
  /** Optional local overlay authority. Omitted production surfaces use the body. */
  portalTarget?: HTMLElement | null;
  /** Modal production surfaces trap focus; contained Lab specimens remain escapable. */
  modal?: boolean;
}) {
  const bounds = useSurfaceBounds(portalTarget);
  const [manuallyPlaced, setManuallyPlaced] = useState(false);
  const stableSize = useMemo(
    () => ({ width: initialSize.width, height: initialSize.height }),
    [initialSize.height, initialSize.width],
  );
  const stableConstraints = useMemo(
    () => ({
      minWidth: constraints.minWidth,
      minHeight: constraints.minHeight,
      maxWidth: constraints.maxWidth,
      maxHeight: constraints.maxHeight,
    }),
    [
      constraints.maxHeight,
      constraints.maxWidth,
      constraints.minHeight,
      constraints.minWidth,
    ],
  );
  const defaults = useMemo(
    () => ({
      [surfaceId]: centerSurfaceRect(stableSize, bounds, stableConstraints, DEFAULT_SURFACE_GRID),
    }),
    [bounds, stableConstraints, stableSize, surfaceId],
  );
  const constraintMap = useMemo(
    () => ({ [surfaceId]: stableConstraints }),
    [stableConstraints, surfaceId],
  );
  const {
    layout,
    moveSurface,
    resizeSurface,
    persistenceState,
    setSurfaceRect,
  } = usePersistentSurfaceLayout({
    scope: `popup:${surfaceId}`,
    defaults,
    constraints: constraintMap,
    bounds,
    grid: DEFAULT_SURFACE_GRID,
  });
  const { frameRef, portalReady, trapFocus } = useDialogFocus(() => {
    if (dismissible) onDismiss();
  }, initialFocusRef, selectInitialFocus);
  const layerRef = useRef<HTMLDivElement | null>(null);
  const savedRect = layout[surfaceId] ?? defaults[surfaceId];
  const rect = mode === "blocking" ? defaults[surfaceId] : centerOnOpen && !manuallyPlaced
    ? centerSurfaceRect(savedRect, bounds, stableConstraints, DEFAULT_SURFACE_GRID)
    : savedRect;
  const compact = bounds.width < 768 || bounds.height < 520;

  useEffect(() => {
    if (!portalReady || !modal || mode !== "blocking" || !layerRef.current) return;
    const inertRoot = portalTarget ?? document.body;
    const frozen = Array.from(inertRoot.children)
      .filter((element): element is HTMLElement =>
        element instanceof HTMLElement && element !== layerRef.current
      )
      .map((element) => ({ element, inert: element.inert }));
    for (const { element } of frozen) element.inert = true;
    return () => {
      for (const { element, inert } of frozen) element.inert = inert;
    };
  }, [modal, mode, portalReady, portalTarget]);

  if (!portalReady) return null;

  return createPortal(
    <div
      ref={layerRef}
      className={[
        "se-floating-surface-layer",
        mode === "blocking" ? "se-floating-surface-layer--blocking" : "",
        portalTarget ? "se-floating-surface-layer--contained" : "",
        layerClassName,
      ].filter(Boolean).join(" ")}
      onPointerDown={(event) => {
        if (dismissible && dismissOnBackdrop && event.target === event.currentTarget) onDismiss();
      }}
      onKeyDown={modal ? trapFocus : undefined}
    >
      <InteractiveSurface
        label={title}
        rect={rect}
        onMove={(delta) => {
          if (centerOnOpen) {
            setManuallyPlaced(true);
            setSurfaceRect(surfaceId, moveSurfaceRect(rect, delta, bounds, stableConstraints, DEFAULT_SURFACE_GRID));
          } else moveSurface(surfaceId, delta);
        }}
        onResize={(edge, delta) => {
          if (centerOnOpen) {
            setManuallyPlaced(true);
            setSurfaceRect(surfaceId, resizeSurfaceRect(rect, edge, delta, bounds, stableConstraints, DEFAULT_SURFACE_GRID));
          } else resizeSurface(surfaceId, edge, delta);
        }}
        containerRef={frameRef}
        role="dialog"
        ariaModal={modal}
        movable={mode === "floating" && !compact}
        resizable={mode === "floating" && !compact}
        interactionChrome="quiet"
        keyboardStep={DEFAULT_SURFACE_GRID.x}
        pointerStep={DEFAULT_SURFACE_GRID.x}
        className={["se-floating-surface", className].filter(Boolean).join(" ")}
        chromeClassName="se-floating-surface__header"
        moveHandleContent={
          <span className="se-floating-surface__title">{title}</span>
        }
        actions={persistenceState === "error" || dismissible ? (
          <>
            {mode === "floating" && persistenceState === "error" ? (
              <span className="se-floating-surface__save-warning" role="status">
                Layout not saved
              </span>
            ) : null}
            {dismissible ? <DismissControl onDismiss={onDismiss} label={`Close ${title}`} /> : null}
          </>
        ) : undefined}
        contentClassName={[
          "se-floating-surface__body",
          bodyClassName,
        ].filter(Boolean).join(" ")}
      >
        {children}
      </InteractiveSurface>
    </div>,
    portalTarget ?? document.body,
  );
}
