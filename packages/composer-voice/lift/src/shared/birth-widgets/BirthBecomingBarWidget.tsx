import type { BirthCeremonyProjectionV1 } from "./contract-v1";

export interface BirthBecomingBarWidgetProps {
  projection: BirthCeremonyProjectionV1;
  onOpen: () => void;
  onAction: (actionId: string) => void;
}
export function BirthBecomingBarWidget({
  projection,
  onOpen,
  onAction,
}: BirthBecomingBarWidgetProps) {
  const open = projection.moments.find((moment) => moment.id === projection.focusMomentId);
  const primary = projection.actions.find((action) => action.tone === "primary");
  return (
    <section className="se-birth-bar" aria-label="The becoming">
      <button type="button" className="se-birth-bar__open" onClick={onOpen}>
        <span className="se-birth-bar__marks" aria-hidden="true">
          {projection.moments.map((moment) => (
            <span
              key={moment.id}
              className="se-birth-bar__mark"
              data-state={moment.state}
              data-focus={moment.id === projection.focusMomentId ? "" : undefined}
            />
          ))}
        </span>
        <span className="se-birth-bar__body">
          <span className="se-birth-bar__count">{projection.settled}/{projection.total}</span>
          <span className="se-birth-bar__question">
            {projection.createdAgent?.label ?? open?.question ?? "Ready when you are"}
          </span>
        </span>
        <span className="se-birth-bar__chevron" aria-hidden="true">⌃</span>
      </button>
      {primary ? (
        <button
          type="button"
          className="se-birth-bar__confirm"
          disabled={primary.disabled || projection.phase === "creating"}
          onClick={() => onAction(primary.id)}
        >
          {primary.label}
        </button>
      ) : null}
    </section>
  );
}
