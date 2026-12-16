"use client";

import type { SVGProps } from "react";
import type { SemanticIconName } from "./semantic-icons.generated";
import {
  PHOSPHOR_SEMANTIC_ICONS,
  PHOSPHOR_SEMANTIC_ICON_NAMES,
} from "./phosphor-semantic-icons";

export type { SemanticIconName } from "./semantic-icons.generated";

export interface SemanticIconProps
  extends Omit<
    SVGProps<SVGSVGElement>,
    "children" | "fill" | "strokeLinecap" | "strokeLinejoin" | "strokeWidth"
  > {
  name: SemanticIconName;
}

/** Fire's semantic icon boundary, rendered by the pinned Phosphor family. */
export function SemanticIcon({ name, ...props }: SemanticIconProps) {
  const Glyph = PHOSPHOR_SEMANTIC_ICONS[name];

  return (
    <Glyph
      {...props}
      aria-hidden="true"
      focusable="false"
      weight="regular"
      data-semantic-icon-role={name}
      data-semantic-icon-glyph={PHOSPHOR_SEMANTIC_ICON_NAMES[name]}
      data-semantic-icon-family="phosphor"
    />
  );
}
