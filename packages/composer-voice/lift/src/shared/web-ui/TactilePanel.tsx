import type { ElementType, HTMLAttributes, ReactNode } from "react";

type TactilePanelElement =
  | "article"
  | "aside"
  | "div"
  | "footer"
  | "header"
  | "li"
  | "main"
  | "nav"
  | "section"
  | "ul";

export type TactilePanelProps = HTMLAttributes<HTMLElement> & {
  as?: TactilePanelElement;
  children: ReactNode;
};

/**
 * The shared Saint Elmo web material: a soft translucent fill, fine grain,
 * hairline registration edge, and shallow physical depth. Geometry remains
 * owned by the calling app; this primitive owns only the material contract.
 */
export function TactilePanel({
  as = "section",
  children,
  className = "",
  ...props
}: TactilePanelProps) {
  const Component = as as ElementType;
  return (
    <Component
      {...props}
      className={["se-tactile-panel", className].filter(Boolean).join(" ")}
    >
      {children}
    </Component>
  );
}
