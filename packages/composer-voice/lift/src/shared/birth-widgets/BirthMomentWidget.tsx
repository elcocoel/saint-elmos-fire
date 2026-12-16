import type {
  BirthCeremonyFieldV1,
  BirthCeremonyMomentV1,
  BirthCeremonyOptionV1,
} from "./contract-v1";

export interface BirthMomentWidgetProps {
  moment: BirthCeremonyMomentV1;
  onEditField?: (fieldId: string, value: string | readonly string[]) => void;
  busy?: boolean;
}

function readValue(value: string | readonly string[]): string {
  return typeof value === "string" ? value : value.join(" · ");
}

export function BirthMomentWidget({
  moment,
  onEditField,
  busy = false,
}: BirthMomentWidgetProps) {
  return (
    <section className="se-birth-moment" aria-label={moment.title} data-state={moment.state}>
      <header className="se-birth-moment__head">
        <p className="se-birth-eyebrow">{moment.title}</p>
        <p className="se-birth-moment__question">{moment.question}</p>
      </header>

      {moment.state === "unasked" ? (
        <p className="se-birth-moment__empty">
          Nothing has been proposed here yet. Keep talking, or choose the answer yourself.
        </p>
      ) : null}

      <dl className="se-birth-moment__facts">
        {moment.fields.map((field) => (
          <BirthField
            key={field.id}
            field={field}
            busy={busy}
            onEdit={onEditField
              ? (value) => onEditField(field.id, value)
              : undefined}
          />
        ))}
      </dl>

      {moment.missing.length > 0 ? (
        <p className="se-birth-moment__missing">
          Still needed here: {moment.missing.join(", ")}.
        </p>
      ) : null}
    </section>
  );
}

function BirthField({
  field,
  busy,
  onEdit,
}: {
  field: BirthCeremonyFieldV1;
  busy: boolean;
  onEdit?: (value: string | readonly string[]) => void;
}) {
  const control = onEdit ? field.control : undefined;
  return (
    <div className="se-birth-fact">
      <dt className="se-birth-fact__key">
        {field.label}
        {field.note ? <span className="se-birth-fact__note">{field.note}</span> : null}
        <em className="se-birth-fact__source" data-source={field.source}>
          {field.source === "operator" ? "yours" : "from the conversation"}
        </em>
      </dt>
      <dd className="se-birth-fact__value">
        {!control ? (
          <p className="se-birth-fact__read">{readValue(field.value)}</p>
        ) : control.kind === "ranked" ? (
          <RankedField
            label={field.label}
            slots={control.slots}
            values={typeof field.value === "string" ? [] : field.value}
            choices={control.options}
            busy={busy}
            onChange={onEdit!}
          />
        ) : control.kind === "select" ? (
          <select
            className="se-birth-input"
            aria-label={field.label}
            value={readValue(field.value)}
            disabled={busy}
            onChange={(event) => onEdit!(event.target.value)}
          >
            {control.options.map((choice) => (
              <option key={choice.id} value={choice.id}>{choice.label}</option>
            ))}
          </select>
        ) : control.kind === "textarea" ? (
          <textarea
            className="se-birth-input se-birth-input--long"
            aria-label={field.label}
            value={readValue(field.value)}
            rows={control.rows ?? 8}
            disabled={busy}
            onChange={(event) => onEdit!(event.target.value)}
          />
        ) : (
          <input
            className="se-birth-input"
            aria-label={field.label}
            value={readValue(field.value)}
            disabled={busy}
            onChange={(event) => onEdit!(event.target.value)}
          />
        )}
        {field.hint ? <p className="se-birth-fact__hint">{field.hint}</p> : null}
      </dd>
    </div>
  );
}

function RankedField({
  label,
  slots,
  values,
  choices,
  busy,
  onChange,
}: {
  label: string;
  slots: number;
  values: readonly string[];
  choices: readonly BirthCeremonyOptionV1[];
  busy: boolean;
  onChange: (value: readonly string[]) => void;
}) {
  return (
    <div className="se-birth-ranked">
      {Array.from({ length: slots }, (_unused, rank) => (
        <select
          key={rank}
          className="se-birth-input"
          aria-label={`${label} — rank ${rank + 1}`}
          value={values[rank] ?? ""}
          disabled={busy}
          onChange={(event) => {
            const next = [...values];
            if (event.target.value) next[rank] = event.target.value;
            else next.splice(rank, 1);
            onChange([...new Set(next.filter(Boolean))].slice(0, slots));
          }}
        >
          <option value="">{rank === 0 ? "Choose the first…" : "None"}</option>
          {choices.map((choice) => (
            <option key={choice.id} value={choice.id}>{choice.label}</option>
          ))}
        </select>
      ))}
    </div>
  );
}
