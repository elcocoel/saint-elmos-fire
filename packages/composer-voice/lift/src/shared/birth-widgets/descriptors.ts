import type { WidgetDescriptor } from "../widget-shell";

// Registering these descriptors is the whole adoption cost of the ceremony on a
// new door (ADR-0039 §3): a door that knows them can place the ceremony without
// a single edit to the shell. Geometry here is only the humane first-run seed —
// once the operator moves a widget its rect becomes versioned user state.

export const birthProgressionWidgetDescriptor = {
  id: "birth-progression",
  title: "The becoming",
  capabilityId: "agent.birth.progression",
  defaultRect: { x: 0, y: 0, width: 420, height: 280 }, // token-exempt — neutral widget specimen boundary
  constraints: { minWidth: 280, minHeight: 180 }, // token-exempt — neutral widget containment
  surfaces: ["*"],
} satisfies WidgetDescriptor;

export const birthMomentWidgetDescriptor = {
  id: "birth-moment",
  title: "Moment",
  capabilityId: "agent.birth.moment",
  defaultRect: { x: 0, y: 280, width: 420, height: 320 }, // token-exempt — neutral widget specimen boundary
  constraints: { minWidth: 280, minHeight: 160 }, // token-exempt — neutral widget containment
  surfaces: ["*"],
  // A moment the house knows nothing about is not decorative chrome — it is
  // simply absent (Doctrine 1).
  hideWhenEmpty: true,
} satisfies WidgetDescriptor;

export const birthBecomingBarWidgetDescriptor = {
  id: "birth-becoming-bar",
  title: "The becoming",
  capabilityId: "agent.birth.becomingBar",
  // A docked strip: one line above the composer. Rects are ignored on a dock
  // mount, but the seed keeps the descriptor honest on a canvas.
  defaultRect: { x: 0, y: 0, width: 960, height: 44 }, // token-exempt — neutral widget specimen boundary
  constraints: { minWidth: 240, minHeight: 40 }, // token-exempt — one-line strip containment
  surfaces: ["*"],
} satisfies WidgetDescriptor;

export const birthThresholdWidgetDescriptor = {
  id: "birth-threshold",
  title: "The threshold",
  capabilityId: "agent.birth.threshold",
  defaultRect: { x: 0, y: 600, width: 420, height: 200 }, // token-exempt — neutral widget specimen boundary
  constraints: { minWidth: 280, minHeight: 140 }, // token-exempt — neutral widget containment
  surfaces: ["*"],
} satisfies WidgetDescriptor;

export const birthCeremonyWidgetDescriptor = {
  id: "birth-ceremony",
  title: "Birth ceremony",
  capabilityId: "agent.birth.ceremony",
  defaultRect: { x: 0, y: 0, width: 420, height: 720 }, // token-exempt — neutral widget specimen boundary
  constraints: { minWidth: 300, minHeight: 320 }, // token-exempt — neutral widget containment
  surfaces: ["*"],
} satisfies WidgetDescriptor;
