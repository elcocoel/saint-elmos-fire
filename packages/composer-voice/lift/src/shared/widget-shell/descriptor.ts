// Sovereign widget system — the NEUTRAL CORE. Zero runtime dependencies (no
// React, no DOM), so a future native renderer (SwiftUI) can read the very same
// registry + manifest and draw the widget natively at the same geometry. Only
// the web renderer (WidgetSurface.tsx) is web-typed. See
// apps/fire/DESIGN-SOVEREIGN-WIDGETS.md §5a (the native-future principle).

/**
 * Surfaces a widget MAY mount on. Known names align with the navigation
 * manifest's surface identities (ADR-0033), but the type remains open so a new
 * door can register its own surface without editing the neutral shell first.
 */
export type SurfaceKind = "home" | "floor" | "boardroom" | (string & {});

/** Allow a portable widget on any host surface. Door manifests still decide mount. */
export type WidgetSurfaceTarget = SurfaceKind | "*";

/**
 * Capabilities a widget requires of its host door. Kept deliberately minimal
 * (operator ruling O4, 2026-07-16): the field exists so we never retrofit one,
 * but the vocabulary starts and stays at `voice` (the composer's voice cluster)
 * until a real second capability arrives.
 */
export type WidgetCapability = "voice";

/**
 * First-run geometry seed. Once the operator moves or resizes a widget its rect
 * becomes versioned USER STATE (usePersistentSurfaceLayout) and this is never
 * re-read for that widget — the descriptor is not a second description of a moved
 * UI tree. Structurally compatible with web-ui's `SurfaceRect`.
 */
export interface WidgetRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Minimum (and optional maximum) size for a widget. Mirrors web-ui constraints. */
export interface WidgetConstraints {
  minWidth: number;
  minHeight: number;
  maxWidth?: number;
  maxHeight?: number;
}

/**
 * A widget's self-description: identity + frame + humane geometry + what it
 * needs. Pure data — no door VM, no React. This is what a marketplace power-up
 * would ship (when a marketplace exists, ADR-0039 §3) and what a native renderer
 * reads. Registering a descriptor makes a widget placeable with zero shell edits.
 */
export interface WidgetDescriptor {
  /** Stable, unique id, e.g. `composer`, `usage-capacity`, `agents`. */
  id: string;
  /** Header label. Copy belongs to the shared COPY-MAP, not literals. */
  title: string;
  /**
   * Stable capability identity projected by this widget. It is intentionally an
   * opaque string here: the neutral renderer does not own the capability
   * registry, and generated door clients bind this value to that backend
   * contract without teaching the shell about civic or session semantics.
   */
  capabilityId?: string;
  /** Humane first-run geometry (see WidgetRect — user state overrides it). */
  defaultRect: WidgetRect;
  /** Minimum size limits. */
  constraints: WidgetConstraints;
  /** Which surfaces this widget may mount on; `*` means host-admissible. */
  surfaces: WidgetSurfaceTarget[];
  /** Capabilities the host must satisfy, or the widget is omitted (Doctrine 1). */
  requires?: WidgetCapability[];
  /** Empty data omits this projection instead of rendering decorative chrome. */
  hideWhenEmpty?: boolean;
}
