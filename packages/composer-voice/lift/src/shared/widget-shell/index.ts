export type {
  SurfaceKind,
  WidgetCapability,
  WidgetConstraints,
  WidgetDescriptor,
  WidgetRect,
} from "./descriptor";
export { createWidgetRegistry } from "./registry";
export type { WidgetRegistry } from "./registry";
export { resolveSurface } from "./resolve";
export type {
  ResolvedSurface,
  ResolvedWidget,
  ResolveSurfaceInput,
  WidgetAvailability,
  WidgetOmission,
  WidgetOmissionReason,
  WidgetPlacement,
  WidgetUserPreference,
} from "./resolve";
export {
  describeOmission,
  isAuthoringContradiction,
  reportOmissions,
} from "./omissions";
export { WidgetSurface } from "./WidgetSurface";
export type { WidgetBinding, WidgetSurfaceProps } from "./WidgetSurface";
export { WidgetDock } from "./WidgetDock";
export type { DockedWidgetBinding, WidgetDockProps } from "./WidgetDock";
