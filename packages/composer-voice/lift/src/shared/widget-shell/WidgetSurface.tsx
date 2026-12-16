// The WEB renderer for the sovereign widget system. It is the only web-typed part
// of the package: it takes a door's registry + placements-with-bindings, runs the
// neutral resolver, and draws each visible widget in a movable/resizable
// InteractiveSurface on a SurfaceCanvas, with geometry persisted as user state.
// A future native renderer would supply its own surface host against the SAME
// neutral core (descriptor/registry/resolve). See DESIGN-SOVEREIGN-WIDGETS.md §5a.

import { useMemo, type ReactNode } from "react";
import {
  DEFAULT_SURFACE_GRID,
  InteractiveSurface,
  SurfaceCanvas,
  surfaceLayoutHeight,
  usePersistentSurfaceLayout,
} from "../web-ui";
import type { SurfaceKind, WidgetCapability } from "./descriptor";
import type { WidgetRegistry } from "./registry";
import { reportOmissions } from "./omissions";
import {
  resolveSurface,
  type WidgetAvailability,
  type WidgetPlacement,
  type WidgetUserPreference,
} from "./resolve";

/** A placement plus the door-authored content it renders (its VM/actions). */
export interface WidgetBinding extends WidgetPlacement {
  bind: () => ReactNode;
}

export interface WidgetSurfaceProps {
  /** App id, e.g. `fire` — half of the persistence scope. */
  app: string;
  /** The surface being composed, e.g. `floor` — the other half of the scope. */
  surface: SurfaceKind;
  /** The registry of known widget descriptors. */
  registry: WidgetRegistry;
  /** Ordered placements-with-bindings this door declares for this surface. */
  placements: readonly WidgetBinding[];
  /** Capabilities this door satisfies; widgets requiring more are omitted. */
  capabilities?: readonly WidgetCapability[];
  /** Canonical per-account overlay; app defaults remain immutable. */
  preferences?: Readonly<Record<string, WidgetUserPreference>>;
  /** Current truth about each widget's source/content. */
  availability?: Readonly<Record<string, WidgetAvailability>>;
  /** Canvas bounds the layout engine constrains movement/resize within. */
  bounds: { width: number; height: number };
  /** Minimum canvas height. */
  minHeight?: number;
  /**
   * Persistence scope override. Defaults to `${app}:${surface}:${visibleIds}`.
   * A door migrating an existing surface passes its legacy scope string so saved
   * user layouts survive the move onto the shared renderer.
   */
  scope?: string;
}

/**
 * Render a door's widget manifest for one surface. Geometry is versioned user
 * state (usePersistentSurfaceLayout), scoped per (app, surface, visible set).
 */
export function WidgetSurface({
  app,
  surface,
  registry,
  placements,
  capabilities,
  preferences,
  availability,
  bounds,
  minHeight = 400,
  scope,
}: WidgetSurfaceProps) {
  // Resolution depends only on ids/surface/registry/capabilities — NOT on the
  // (new-each-render) bind closures — so key it on a stable signature. Without
  // this, a widget that re-renders on every keystroke (e.g. the composer) would
  // hand the layout hook a fresh defaults object each time and re-seed geometry.
  const resolutionKey =
    placements.map((placement) => placement.id).join("\0") +
    "|" +
    (capabilities ?? []).join("\0") +
    "|" +
    JSON.stringify(Object.entries(preferences ?? {}).sort(([a], [b]) => a.localeCompare(b))) +
    "|" +
    JSON.stringify(Object.entries(availability ?? {}).sort(([a], [b]) => a.localeCompare(b)));
  const resolved = useMemo(
    () => {
      const result = resolveSurface({
        registry,
        surface,
        placements,
        capabilities,
        preferences,
        availability,
      });
      // The canvas said nothing at all about what it dropped. Same seam as the
      // dock's, so the same report — one of them being quiet is how a door
      // loses a widget without anyone learning that it did.
      reportOmissions(app, surface, result.omitted);
      return result;
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [registry, surface, resolutionKey],
  );
  const visibleIds = resolved.widgets.map((widget) => widget.descriptor.id);
  const bindById = new Map(placements.map((placement) => [placement.id, placement.bind]));

  const { layout, moveSurface, resizeSurface, resetLayout, persistenceState } =
    usePersistentSurfaceLayout({
      scope: scope ?? `${app}:${surface}:${visibleIds.join(".")}`,
      defaults: resolved.defaults,
      constraints: resolved.constraints,
      bounds,
      grid: DEFAULT_SURFACE_GRID,
      collisionGap: DEFAULT_SURFACE_GRID.x,
    });

  const height = surfaceLayoutHeight(layout, 24, minHeight);

  return (
    <SurfaceCanvas
      height={height}
      onReset={resetLayout}
      persistenceState={persistenceState}
      grid={DEFAULT_SURFACE_GRID}
    >
      {resolved.widgets.map((widget) => (
        <InteractiveSurface
          key={widget.descriptor.id}
          label={widget.descriptor.title}
          rect={layout[widget.descriptor.id] ?? widget.descriptor.defaultRect}
          onMove={(delta) => moveSurface(widget.descriptor.id, delta)}
          onResize={(edge, delta) => resizeSurface(widget.descriptor.id, edge, delta)}
          keyboardStep={DEFAULT_SURFACE_GRID.x}
          pointerStep={DEFAULT_SURFACE_GRID.x}
        >
          {bindById.get(widget.descriptor.id)?.()}
        </InteractiveSurface>
      ))}
    </SurfaceCanvas>
  );
}
