'use client';

export function DismissControl({
  onDismiss,
  label = "Close",
  className = "",
}: {
  onDismiss: () => void;
  label?: string;
  className?: string;
}) {
  return (
    <button
      type="button"
      className={["se-dismiss-control", className].filter(Boolean).join(" ")}
      onClick={onDismiss}
      aria-label={label}
      title={label}
    >
      <svg
        width="16"
        height="16"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        aria-hidden="true"
      >
        <path d="M18 6 6 18M6 6l12 12" />
      </svg>
    </button>
  );
}
