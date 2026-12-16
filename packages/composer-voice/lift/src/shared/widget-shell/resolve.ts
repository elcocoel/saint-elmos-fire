// The manifest resolver — the PURE HEART of the widget system. Given a registry,
// a surface, and a door's ordered placements, decide which widgets are visible
// (registered + surface-allowed + capabilities-met) and assemble the geometry
// maps a renderer feeds to its layout engine. No React, no DOM — a web renderer
// and a future native renderer share this exact decision. Fully unit-tested.

import type {
  SurfaceKind,
  WidgetCapability,
  WidgetConstraints,
  WidgetDescriptor,
  WidgetRect,
} from "./descriptor";
import type { WidgetRegistry } from "./registry";

/**
 * One neutral placement: which widget, in what order (and an optional ordering
 * hint). The web layer pairs this id with a door-authored `bind()`; the neutral
 * resolver only needs the id.
 */
export interface WidgetPlacement {
  id: string;
  slotHint?: string;
  /**
   * Optional per-instance first-run geometry, overriding the descriptor's
   * `defaultRect` for this placement only. For a door that seeds a different
   * humane position depending on which other widgets are present (e.g. a widget
   * that rises to fill a column when an optional neighbour is absent). Still only
   * a first-run seed — user state overrides it (see WidgetRect).
   */
  defaultRect?: WidgetRect;
}

/** Serializable per-account overlay. App descriptors remain immutable defaults. */
export interface WidgetUserPreference {
  visible?: boolean;
  surface?: SurfaceKind;
  rect?: WidgetRect;
  collapsed?: boolean;
}

/** Door-supplied truth about a widget's current source and content. */
export type WidgetAvailability =
  | "available"
  | "empty"
  | "unavailable"
  | "unauthorized"
  | "disconnected";

/** Why a placement was dropped — surfaced honestly (Doctrine 2: nothing silent). */
export type WidgetOmissionReason =
  | "unregistered"
  | "surface"
  | "capability"
  | "user-hidden"
  | "user-surface"
  | "empty"
  | "unavailable"
  | "unauthorized"
  | "disconnected";

/** One dropped placement and the honest reason it was dropped. */
export interface WidgetOmission {
  id: string;
  reason: WidgetOmissionReason;
}

export interface ResolveSurfaceInput {
  registry: WidgetRegistry;
  surface: SurfaceKind;
  /** Ordered placements the door's manifest declares for this surface. */
  placements: readonly WidgetPlacement[];
  /**
   * Capabilities the host door satisfies. A widget whose `requires` are not all
   * met is omitted, not faked (Doctrine 1). Omitted / empty = door offers none.
   */
  capabilities?: readonly WidgetCapability[];
  /** Canonical account preference overlay, keyed by stable widget id. */
  preferences?: Readonly<Record<string, WidgetUserPreference>>;
  /** Current source/content state, keyed by stable widget id. */
  availability?: Readonly<Record<string, WidgetAvailability>>;
}

export interface ResolvedWidget {
  descriptor: WidgetDescriptor;
  slotHint?: string;
  collapsed?: boolean;
}

export interface ResolvedSurface {
  /** Visible widgets, in manifest order. */
  widgets: ResolvedWidget[];
  /** id → first-run rect, for the layout engine's `defaults`. */
  defaults: Record<string, WidgetRect>;
  /** id → constraints, for the layout engine's `constraints`. */
  constraints: Record<string, WidgetConstraints>;
  /** Placements dropped, each with its honest reason. */
  omitted: WidgetOmission[];
}

/**
 * Resolve a door's manifest against a registry for one surface. Pure and
 * deterministic: same inputs → same visible set + geometry maps + omission log.
 */
export function resolveSurface(input: ResolveSurfaceInput): ResolvedSurface {
  const offered = new Set<WidgetCapability>(input.capabilities ?? []);
  const widgets: ResolvedWidget[] = [];
  const defaults: Record<string, WidgetRect> = {};
  const constraints: Record<string, WidgetConstraints> = {};
  const omitted: ResolvedSurface["omitted"] = [];

  for (const placement of input.placements) {
    const descriptor = input.registry.get(placement.id);
    if (!descriptor) {
      omitted.push({ id: placement.id, reason: "unregistered" });
      continue;
    }
    const preference = input.preferences?.[descriptor.id];
    if (preference?.visible === false) {
      omitted.push({ id: placement.id, reason: "user-hidden" });
      continue;
    }
    if (preference?.surface != null && preference.surface !== input.surface) {
      omitted.push({ id: placement.id, reason: "user-surface" });
      continue;
    }
    if (!descriptor.surfaces.includes("*") && !descriptor.surfaces.includes(input.surface)) {
      omitted.push({ id: placement.id, reason: "surface" });
      continue;
    }
    const capabilityUnmet = (descriptor.requires ?? []).some(
      (capability) => !offered.has(capability),
    );
    if (capabilityUnmet) {
      omitted.push({ id: placement.id, reason: "capability" });
      continue;
    }
    const availability = input.availability?.[descriptor.id] ?? "available";
    if (availability === "empty" && descriptor.hideWhenEmpty === true) {
      omitted.push({ id: placement.id, reason: "empty" });
      continue;
    }
    if (
      availability === "unavailable"
      || availability === "unauthorized"
      || availability === "disconnected"
    ) {
      omitted.push({ id: placement.id, reason: availability });
      continue;
    }
    widgets.push({
      descriptor,
      slotHint: placement.slotHint,
      collapsed: preference?.collapsed,
    });
    defaults[descriptor.id] = preference?.rect ?? placement.defaultRect ?? descriptor.defaultRect;
    constraints[descriptor.id] = descriptor.constraints;
  }

  return { widgets, defaults, constraints, omitted };
}
