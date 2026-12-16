import type {
  BirthCeremonyActionV1,
  BirthCeremonyProjectionV1,
} from "./contract-v1";

export interface BirthThresholdWidgetProps {
  projection: BirthCeremonyProjectionV1;
  onAction: (actionId: string) => void;
}
export function BirthThresholdWidget({ projection, onAction }: BirthThresholdWidgetProps) {
  const creating = projection.phase === "creating";
  return (
    <section className="se-birth-threshold" aria-label="The threshold">
      {projection.createdAgent ? (
        <div className="se-birth-arrival">
          <p className="se-birth-eyebrow">Their place is ready</p>
          <p className="se-birth-arrival__name">
            <span aria-hidden="true">{projection.createdAgent.monogram}</span>
            {projection.createdAgent.label}
          </p>
          <p className="se-birth-threshold__vow">
            Their identity is saved. Meet them when you are ready; the first message is yours.
          </p>
        </div>
      ) : (
        <>
          <p className="se-birth-eyebrow">The threshold</p>
          <p className="se-birth-threshold__vow">
            This creates their identity only. No conversation is sent on their behalf.
          </p>
        </>
      )}

      {projection.readiness.issue ? (
        <p className="se-birth-threshold__issue">{projection.readiness.issue}</p>
      ) : null}
      {projection.notice ? (
        <p className="se-birth-threshold__notice" role="alert">{projection.notice}</p>
      ) : null}

      <div className="se-birth-actions">
        {projection.actions.map((action) => (
          <ActionButton
            key={action.id}
            action={action}
            busy={creating}
            onAction={onAction}
          />
        ))}
      </div>
    </section>
  );
}

function ActionButton({
  action,
  busy,
  onAction,
}: {
  action: BirthCeremonyActionV1;
  busy: boolean;
  onAction: (actionId: string) => void;
}) {
  return (
    <button
      type="button"
      className="se-birth-action"
      data-tone={action.tone}
      disabled={busy || action.disabled}
      onClick={() => onAction(action.id)}
    >
      <span className="se-birth-action__label">{action.label}</span>
      {action.detail ? <span className="se-birth-action__detail">{action.detail}</span> : null}
    </button>
  );
}
