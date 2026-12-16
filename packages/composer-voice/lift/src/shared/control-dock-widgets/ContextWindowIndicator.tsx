import type { CSSProperties } from "react";

export interface ContextWindowIndicatorProps {
  usedTokens?: number | null;
  limitTokens?: number | null;
  className?: string;
}

type ContextProgressStyle = CSSProperties & {
  "--context-window-progress-offset": string;
};

/**
 * Pure projection of normalized runtime context facts. Missing facts render
 * nothing: the shared widget never guesses a model's effective limit.
 */
export function ContextWindowIndicator({
  usedTokens,
  limitTokens,
  className,
}: ContextWindowIndicatorProps) {
  if (
    typeof usedTokens !== "number" ||
    !Number.isFinite(usedTokens) ||
    typeof limitTokens !== "number" ||
    !Number.isFinite(limitTokens) ||
    limitTokens <= 0
  ) {
    return null;
  }

  const used = Math.max(0, usedTokens);
  const ratio = used / limitTokens;
  const visibleRatio = Math.min(1, ratio);
  const percent = Math.round(ratio * 100);
  const label = `${used.toLocaleString()} of ${limitTokens.toLocaleString()} context tokens used · ${percent}% toward compaction`;
  const style: ContextProgressStyle = {
    "--context-window-progress-offset": String(1 - visibleRatio),
  };

  return (
    <span
      className={["se-context-window", className].filter(Boolean).join(" ")}
      role="img"
      aria-label={label}
      title={label}
      style={style}
    >
      <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
        <circle className="se-context-window-track" cx="12" cy="12" r="9" pathLength="1" />
        <circle className="se-context-window-progress" cx="12" cy="12" r="9" pathLength="1" />
      </svg>
    </span>
  );
}
