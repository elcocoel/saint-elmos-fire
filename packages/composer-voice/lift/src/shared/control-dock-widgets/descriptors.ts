import type { WidgetDescriptor } from "../widget-shell";

// EVERY widget in this family is host-admissible ("*"), and that is a rule, not
// a coincidence.
//
// `ControlDockWidget` takes `surface: SurfaceKind` FROM ITS CALLER and hands it
// straight to the child registry. `SurfaceKind` is deliberately open — "a new
// door can register its own surface without editing the neutral shell first"
// (widget-shell/descriptor.ts) — so this package cannot know the vocabulary it
// will be called with, and a list of names written here is a guess about
// doors that do not exist yet.
//
// These four carried such a list until 2026-08-07, and it did what a guess
// does: a room mounted the dock correctly, the resolver dropped every child
// because "room" was not on the list, and the composer and voice controls
// rendered nothing at all with no visible failure. The door's manifest is the
// authority on where a widget mounts ("`*` means host-admissible. Door
// manifests still decide mount." — descriptor.ts) and it was already saying
// yes; the list was a second gate over a decision that had an owner.
//
// If a widget here should NOT reach some future surface, that belongs in that
// door's manifest, where the door can say so about the door.

export const statusBarWidgetDescriptor: WidgetDescriptor = {
  id: "status-bar",
  title: "Status bar",
  defaultRect: { x: 0, y: 0, width: 960, height: 32 },
  constraints: { minWidth: 280, minHeight: 28 },
  surfaces: ["*"],
};

export const textComposerWidgetDescriptor: WidgetDescriptor = {
  id: "text-composer",
  title: "Text composer",
  defaultRect: { x: 0, y: 32, width: 640, height: 220 },
  constraints: { minWidth: 280, minHeight: 160 },
  surfaces: ["*"],
};

export const voiceControlsWidgetDescriptor: WidgetDescriptor = {
  id: "voice-controls",
  title: "Voice controls",
  defaultRect: { x: 640, y: 32, width: 320, height: 220 },
  constraints: { minWidth: 280, minHeight: 160 },
  surfaces: ["*"],
};

export const navigationBarWidgetDescriptor: WidgetDescriptor = {
  id: "navigation-bar",
  title: "Navigation bar",
  defaultRect: { x: 0, y: 252, width: 960, height: 56 },
  constraints: { minWidth: 280, minHeight: 48 },
  surfaces: ["*"],
};

export const controlDockWidgetDescriptor: WidgetDescriptor = {
  id: "control-dock",
  title: "Control dock",
  defaultRect: { x: 0, y: 0, width: 960, height: 308 },
  constraints: { minWidth: 280, minHeight: 220 },
  surfaces: ["*"],
};
