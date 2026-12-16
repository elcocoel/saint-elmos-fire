import type { ReactNode } from "react";

export interface WorkspaceFrameProps {
  header?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  className?: string;
}

/**
 * The sole viewport owner for a workspace.
 *
 * Route surfaces fill the bounded middle region; they never participate in
 * viewport arithmetic themselves. The shared stylesheet also clamps the direct
 * route child, so a legacy or future `100vh` claim cannot push workspace chrome
 * outside the visible frame.
 */
export function WorkspaceFrame({
  header,
  children,
  footer,
  className,
}: WorkspaceFrameProps) {
  return (
    <div
      className={["se-workspace-frame", className].filter(Boolean).join(" ")}
      data-workspace-frame=""
    >
      {header}
      <div className="se-workspace-frame__route">{children}</div>
      {footer}
    </div>
  );
}
