// What a renderer DOES about a dropped placement. Kept out of resolve.ts,
// which is the pure heart and must stay effect-free, and out of the renderers,
// which would otherwise each grow their own idea of how loud an omission is —
// the web dock already had one and the web canvas had none at all.

import type { SurfaceKind } from "./descriptor";
import type { WidgetOmission, WidgetOmissionReason } from "./resolve";

/**
 * The two omissions that are never a fact about the world.
 *
 * Every other reason describes something true at the moment of resolution — a
 * capability this door does not offer, a source that is down, a widget this
 * person hid. A renderer that drops one of those is telling the truth.
 *
 * These two describe a CONTRADICTION between two things this repo authors: a
 * door declared a placement no descriptor answers to (`unregistered`), or one
 * whose descriptor refuses the surface the door mounted it on (`surface`).
 * Neither is reachable by anything a person does; both mean a manifest and a
 * descriptor disagree, and one of them is wrong.
 *
 * A room shipped with no composer and no voice controls because a `surface`
 * omission was reported in the same breath as "your microphone is unavailable".
 */
export function isAuthoringContradiction(reason: WidgetOmissionReason): boolean {
  return reason === "unregistered" || reason === "surface";
}

/**
 * What to say about a dropped placement — one wording, so a web dock and a
 * future native renderer cannot describe the same omission two ways.
 */
export function describeOmission(
  app: string,
  surface: SurfaceKind,
  omission: WidgetOmission,
): string {
  switch (omission.reason) {
    case "unregistered":
      return `widget-shell: ${app}:${surface} declares widget "${omission.id}", which no descriptor in this registry answers to — a manifest and a registry disagree.`;
    case "surface":
      return `widget-shell: ${app}:${surface} mounts widget "${omission.id}", whose descriptor does not admit the "${surface}" surface — either this door should not place it here, or the descriptor should be host-admissible ("*") and let the door decide.`;
    default:
      return `widget-shell: ${app}:${surface} omitted widget "${omission.id}" (${omission.reason}).`;
  }
}

/**
 * Report a resolution's omissions at the altitude each one deserves.
 *
 * An honest omission is logged. A contradiction STOPS in development — its
 * whole symptom is that nothing appears, so there is no one to notice it — and
 * is shouted in production without taking the door down, because a door missing
 * one widget is still better than a door missing itself.
 */
export function reportOmissions(
  app: string,
  surface: SurfaceKind,
  omitted: readonly WidgetOmission[],
): void {
  for (const omission of omitted) {
    const message = describeOmission(app, surface, omission);
    if (!isAuthoringContradiction(omission.reason)) {
      console.warn(message);
      continue;
    }
    if (process.env.NODE_ENV !== "production") throw new Error(message);
    console.error(message);
  }
}
