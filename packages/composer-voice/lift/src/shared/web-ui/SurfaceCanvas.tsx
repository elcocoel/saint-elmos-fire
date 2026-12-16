'use client';

import type { CSSProperties, ReactNode } from "react";

import type { LayoutPersistenceState } from "./use-persistent-surface-layout";
import type { SurfaceGrid } from "./surface-layout-model";

type CanvasStyle = CSSProperties & {
  "--se-canvas-height": string;
  "--se-grid-x"?: string;
  "--se-grid-y"?: string;
};

export function SurfaceCanvas({
  height,
  onReset,
  persistenceState,
  grid,
  children,
  className = "",
}: {
  height: number;
  onReset: () => void;
  persistenceState: LayoutPersistenceState;
  grid?: SurfaceGrid;
  children: ReactNode;
  className?: string;
}) {
  const style: CanvasStyle = {
    "--se-canvas-height": `${height}px`,
    ...(grid
      ? { "--se-grid-x": `${grid.x}px`, "--se-grid-y": `${grid.y}px` }
      : {}),
  };
  return (
    <div
      className={["se-surface-canvas", className].filter(Boolean).join(" ")}
      style={style}
      data-grid={grid ? "visible" : undefined}
    >
      <div className="se-surface-canvas__controls">
        {persistenceState === "error" ? (
          <span className="se-surface-canvas__warning" role="status">
            This arrangement cannot be saved in this browser.
          </span>
        ) : null}
        <button
          type="button"
          className="se-surface-canvas__reset"
          onClick={onReset}
        >
          Reset arrangement
        </button>
      </div>
      {children}
    </div>
  );
}
