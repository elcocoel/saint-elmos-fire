import type {
  BirthCeremonyMomentV1,
  BirthCeremonyProjectionV1,
} from "./contract-v1";

const STATE_WORD = {
  unasked: "Not yet asked",
  forming: "Taking shape",
  settled: "Settled",
} as const;

export interface BirthProgressionWidgetProps {
  projection: BirthCeremonyProjectionV1;
  activeMomentId?: string | null;
  onSelectMoment?: (id: string) => void;
}
function fieldText(moment: BirthCeremonyMomentV1): string {
  if (moment.state === "unasked") return moment.question;
  if (moment.missing.length > 0) return `Still needs ${moment.missing.join(", ")}`;
  return moment.fields
    .map((field) => Array.isArray(field.value) ? field.value.join(" · ") : field.value)
    .filter(Boolean)
    .join(" · ");
}

export function BirthProgressionWidget({
  projection,
  activeMomentId = null,
  onSelectMoment,
}: BirthProgressionWidgetProps) {
  return (
    <section className="se-birth-progression" aria-label="The becoming">
      <header className="se-birth-progression__head">
        <p className="se-birth-eyebrow">The becoming</p>
        <p className="se-birth-progression__count">
          {projection.settled} of {projection.total} settled
        </p>
      </header>
      <ol className="se-birth-progression__list">
        {projection.moments.map((moment) => (
          <li key={moment.id}>
            <button
              type="button"
              className="se-birth-moment-row"
              data-state={moment.state}
              data-blocking={moment.blocksCreation ? "" : undefined}
              data-active={moment.id === activeMomentId ? "" : undefined}
              aria-current={moment.id === activeMomentId ? "step" : undefined}
              onClick={onSelectMoment ? () => onSelectMoment(moment.id) : undefined}
            >
              <span className="se-birth-moment-row__mark" aria-hidden="true" />
              <span className="se-birth-moment-row__body">
                <span className="se-birth-moment-row__title">{moment.title}</span>
                <span className="se-birth-moment-row__summary">{fieldText(moment)}</span>
              </span>
              <span className="se-birth-moment-row__state">{STATE_WORD[moment.state]}</span>
            </button>
          </li>
        ))}
      </ol>
    </section>
  );
}
