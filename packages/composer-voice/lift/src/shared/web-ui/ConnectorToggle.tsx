"use client";

export function ConnectorToggle({
  on,
  label,
  ariaLabel,
  disabled = false,
  onToggle,
}: {
  on: boolean;
  label?: string;
  ariaLabel?: string;
  disabled?: boolean;
  onToggle: (next: boolean) => void;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      aria-label={ariaLabel}
      aria-pressed={on}
      onClick={() => onToggle(!on)}
      className="se-connector-toggle"
    >
      {label ? (
        <span className="se-connector-toggle__label">
          {label}
        </span>
      ) : null}
      <span className="se-connector-toggle__state">
        {on ? "On" : "Off"}
      </span>
    </button>
  );
}
