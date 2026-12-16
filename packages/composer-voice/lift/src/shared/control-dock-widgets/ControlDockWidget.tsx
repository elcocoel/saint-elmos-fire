import { useMemo, type CSSProperties, type ReactNode } from "react";
import {
  createWidgetRegistry,
  WidgetDock,
  type DockedWidgetBinding,
  type SurfaceKind,
} from "../widget-shell";
import {
  navigationBarWidgetDescriptor,
  statusBarWidgetDescriptor,
  textComposerWidgetDescriptor,
  voiceControlsWidgetDescriptor,
} from "./descriptors";

const CONTROL_DOCK_CHILD_REGISTRY = createWidgetRegistry([
  statusBarWidgetDescriptor,
  textComposerWidgetDescriptor,
  voiceControlsWidgetDescriptor,
  navigationBarWidgetDescriptor,
]);

export interface ControlDockWidgetProps {
  app: string;
  surface: SurfaceKind;
  status?: ReactNode;
  composer?: ReactNode;
  voice?: ReactNode;
  navigation?: ReactNode;
  className?: string;
  style?: CSSProperties;
  resizeHandle?: ReactNode;
}

export function ControlDockWidget({
  app,
  surface,
  status,
  composer,
  voice,
  navigation,
  className,
  style,
  resizeHandle,
}: ControlDockWidgetProps) {
  const navigationOnly = Boolean(navigation) && !status && !composer && !voice;
  const placements = useMemo<DockedWidgetBinding[]>(
    () => [
      ...(status ? [{ id: "status-bar", bind: () => status }] : []),
      ...(composer ? [{ id: "text-composer", bind: () => composer }] : []),
      ...(voice ? [{ id: "voice-controls", bind: () => voice }] : []),
      ...(navigation ? [{ id: "navigation-bar", bind: () => navigation }] : []),
    ],
    [status, composer, voice, navigation],
  );

  return (
    <footer
      className={["se-control-dock", className].filter(Boolean).join(" ")}
      data-widget-meta="control-dock"
      data-navigation-only={navigationOnly ? "" : undefined}
      style={style}
    >
      {resizeHandle}
      <div className="se-control-dock-layout">
        <WidgetDock
          app={`${app}:control-dock`}
          surface={surface}
          registry={CONTROL_DOCK_CHILD_REGISTRY}
          placements={placements}
        />
      </div>
    </footer>
  );
}
