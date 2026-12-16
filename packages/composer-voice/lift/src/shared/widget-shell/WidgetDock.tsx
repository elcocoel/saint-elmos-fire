// The DOCKED web renderer for the sovereign widget system. Same neutral
// resolution as WidgetSurface (registered + surface-allowed + capabilities-met,
// in manifest order) but the mount is a fixed band: no floating, no drag, no
// resize, no persisted geometry. Geometry is only user state on a canvas mount;
// a dock has none, so descriptors' rects are ignored here. This is the operator's
// bottom-band ruling (DESIGN-SOVEREIGN-WIDGETS.md §6 O2) made literal: a widget
// can be sovereign — resolved through the shared registry/manifest seam — while
// staying stuck to the bottom of its door.

import { useMemo, type ReactNode } from "react";
import type { SurfaceKind, WidgetCapability } from "./descriptor";
import type { WidgetRegistry } from "./registry";
import { reportOmissions } from "./omissions";
import { resolveSurface, type WidgetPlacement } from "./resolve";

/** A placement plus the door-authored content it renders (its VM/actions). */
export interface DockedWidgetBinding extends WidgetPlacement {
  bind: () => ReactNode;
}

export interface WidgetDockProps {
  /** App id, e.g. `fire` — identifies the door for omission logging. */
  app: string;
  /** The surface being composed, e.g. `floor`. */
  surface: SurfaceKind;
  /** The registry of known widget descriptors. */
  registry: WidgetRegistry;
  /** Ordered placements-with-bindings this door declares for this dock. */
  placements: readonly DockedWidgetBinding[];
  /** Capabilities this door satisfies; widgets requiring more are omitted. */
  capabilities?: readonly WidgetCapability[];
}

/**
 * Render a door's widget manifest as a docked band. The widgets stack in
 * manifest order; each supplies its own chrome (a docked widget is flush with
 * the door, not framed like a floating one).
 */
export function WidgetDock({
  app,
  surface,
  registry,
  placements,
  capabilities,
}: WidgetDockProps) {
  // Resolution depends only on ids/surface/registry/capabilities — NOT on the
  // (new-each-render) bind closures — so key it on a stable signature (the
  // composer re-renders every keystroke).
  const resolutionKey =
    placements.map((placement) => placement.id).join(" ") +
    "|" +
    (capabilities ?? []).join(" ");
  const resolved = useMemo(() => {
    const result = resolveSurface({ registry, surface, placements, capabilities });
    // Nothing silent (Doctrine 2), and not everything at one volume.
    reportOmissions(app, surface, result.omitted);
    return result;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [registry, surface, resolutionKey]);
  const bindById = new Map(placements.map((placement) => [placement.id, placement.bind]));

  return (
    <>
      {resolved.widgets.map((widget) => (
        <div key={widget.descriptor.id} data-widget={widget.descriptor.id}>
          {bindById.get(widget.descriptor.id)?.()}
        </div>
      ))}
    </>
  );
}
