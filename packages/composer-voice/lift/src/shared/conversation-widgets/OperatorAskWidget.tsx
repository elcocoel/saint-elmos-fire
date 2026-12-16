"use client";

import { useMemo, useRef, useState, type FormEvent } from "react";

import { InteractionSubmissionGate } from "./interaction-submission";
import { HermesMcpSetupWidget } from "./HermesMcpSetupWidget";
import type { NativeMcpOperation } from "./hermes-mcp-setup";
import {
  askFieldAnswerLabel,
  canSubmitOperatorAnswers,
  operatorAskFields,
  type OperatorAskField,
  type OperatorAskKind,
  type OperatorAskValues,
} from "./operator-ask-contract";

export type { OperatorAskKind } from "./operator-ask-contract";
export interface OperatorAskRequest {
  kind: OperatorAskKind;
  requestId: string;
  prompt: string;
  choices?: string[];
  masked?: boolean;
  meta?: string;
  title?: string;
  detail?: string;
  interactionClass?: string;
  fields?: OperatorAskField[];
}
export interface OperatorAskWidgetProps {
  ask: OperatorAskRequest;
  /** `values` is the contract; `answer` stays the first field's value. */
  onAnswer: (answer: string, values: OperatorAskValues) => Promise<void> | void;
  onNativeMcpOperation?: NativeMcpOperation;
}

const KIND_EYEBROW: Record<OperatorAskKind, string> = {
  clarify: "The agent is asking",
  sudo: "Sudo password needed",
  secret: "Secret needed",
};

// Three presentation rules this card repeats, each named once. N-field cards
// multiplied every one of them — the eyebrow now sits on the header and both
// footer buttons, prose on the detail line and every field's label and detail,
// the control padding on every choice chip, every text input and both buttons.
// Written inline they were the same string copied six ways, which is how one
// widget came to hold more raw type and spacing literals than the door's budget
// allows (`scripts/frontend-design-literals.mjs`). Naming them is the fix and
// the reason: a rule that appears three times is a rule, not a value.
const EYEBROW = "font-display text-label uppercase tracking-label";
const PROSE = "font-body leading-relaxed";
const CONTROL_PAD = "px-3 py-1.5";

/**
 * Host-owned parked interaction, rendered through a neutral facts/actions
 * contract.
 *
 * One interaction carries N fields, so a runtime that asked three questions
 * gets three inputs and one submit — it is not flattened to the first one, and
 * the person is not asked to answer three cards in sequence that the runtime
 * sent as one.
 */
export function OperatorAskWidget({ ask, onAnswer, onNativeMcpOperation }: OperatorAskWidgetProps) {
  const fields = useMemo(() => operatorAskFields(ask), [ask]);
  const [values, setValues] = useState<OperatorAskValues>({});
  const [submitting, setSubmitting] = useState(false);
  const submissionGate = useRef(new InteractionSubmissionGate());

  const eyebrow = ask.title || KIND_EYEBROW[ask.kind] || "The agent is asking";
  const single = fields.length === 1;

  function valueOf(field: OperatorAskField): string[] {
    return values[field.id] ?? [];
  }

  function setValue(field: OperatorAskField, next: string[]) {
    setValues((prev) => ({ ...prev, [field.id]: next }));
  }

  function toggle(field: OperatorAskField, option: string) {
    const current = valueOf(field);
    setValue(
      field,
      current.includes(option)
        ? current.filter((entry) => entry !== option)
        : [...current, option],
    );
  }

  async function send(next: OperatorAskValues) {
    if (submissionGate.current.pending) return;
    setSubmitting(true);
    try {
      const head = fields[0];
      const first = (head ? next[head.id] : undefined)?.[0] ?? "";
      const acknowledged = await submissionGate.current.run(() => onAnswer(first, next));
      if (acknowledged) setValues({});
    } catch {
      // The host owns and renders the transport error; keep this card retryable.
    } finally {
      setSubmitting(false);
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!canSubmitOperatorAnswers(fields, values)) return;
    void send(values);
  }

  if (ask.interactionClass === 'mcp_setup' && ask.meta && onNativeMcpOperation) {
    return <HermesMcpSetupWidget request={JSON.parse(ask.meta)} operation={onNativeMcpOperation} onAnswer={onAnswer} />;
  }
  return (
    <section className="border-b border-ost-straw bg-ost-fog px-6 py-3" data-widget-body="operator-ask">
      <p className={`${EYEBROW} text-[var(--text-secondary)]`}>
        {eyebrow}{ask.meta ? ` — ${ask.meta}` : ""}
      </p>
      {ask.detail && (
        <p className={`mt-1 ${PROSE} text-body-sm text-[var(--text-secondary)]`}>{ask.detail}</p>
      )}
      <form onSubmit={submit} className="mt-2 flex flex-col gap-3">
        {fields.map((field) => {
          const masked = field.input === "secret";
          const chosen = valueOf(field);
          const multi = field.input === "multi_choice";
          // Every answer input is named explicitly: the question when there is
          // one, the kind/input's own name when the runtime parked without prose.
          const answerLabel = askFieldAnswerLabel(field);
          return (
            <div key={field.id} className="flex flex-col gap-2" data-ask-field={field.id}>
              {field.label && (
                <p className={`${PROSE} text-base text-[var(--text-primary)]`}>{field.label}</p>
              )}
              {field.detail && (
                <p className={`${PROSE} text-body-sm text-[var(--text-tertiary)]`}>{field.detail}</p>
              )}
              {!!field.options?.length && (
                <div className="flex flex-wrap gap-2">
                  {field.options.map((option) => {
                    const selected = chosen.includes(option.value);
                    return (
                      <button
                        key={option.value}
                        type="button"
                        disabled={submitting}
                        title={option.detail}
                        aria-pressed={multi ? selected : undefined}
                        onClick={() => {
                          if (multi) {
                            toggle(field, option.value);
                            return;
                          }
                          // A single-select field on a single-field card IS the
                          // whole answer — clicking it submits, exactly as the
                          // one-question card always has. On a multi-field card
                          // it only selects; the person still has other fields.
                          if (single) {
                            void send({ ...values, [field.id]: [option.value] });
                            return;
                          }
                          setValue(field, [option.value]);
                        }}
                        className={`rounded-sm border ${CONTROL_PAD} font-body text-body-sm transition-colors disabled:cursor-wait disabled:opacity-60 ${
                          selected
                            ? "border-ost-straw bg-ost-coal text-[var(--code-block-text)]"
                            : "border-[var(--border)] bg-[var(--surface-card)] text-[var(--text-primary)] hover:bg-ost-coal hover:text-[var(--code-block-text)]"
                        }`}
                      >
                        {option.label}
                      </button>
                    );
                  })}
                </div>
              )}
              {(field.allowFreeText !== false || !field.options?.length) && !multi && (
                <input
                  type={masked ? "password" : "text"}
                  aria-label={answerLabel}
                  value={chosen[0] ?? ""}
                  disabled={submitting}
                  onChange={(event) => setValue(field, event.target.value ? [event.target.value] : [])}
                  placeholder={masked ? "••••••••" : "Type an answer — or just say it"}
                  autoComplete={masked ? "off" : undefined}
                  className={`min-w-0 flex-1 rounded-sm border border-[var(--border)] bg-[var(--surface-card)] ${CONTROL_PAD} font-body text-body-sm text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:border-ost-straw focus:outline-none focus:ring-1 focus:ring-ost-straw`}
                />
              )}
            </div>
          );
        })}
        <div className="flex items-center gap-2">
          <button
            type="submit"
            disabled={submitting}
            className={`rounded-sm bg-[var(--cta)] ${CONTROL_PAD} ${EYEBROW} text-[var(--cta-text)] hover:bg-[var(--cta-hover)] disabled:cursor-wait disabled:opacity-60`}
          >
            {submitting ? "Answering…" : "Answer"}
          </button>
          {fields.some((field) => field.input === "secret") && (
            <button
              type="button"
              disabled={submitting}
              onClick={() => void send({})}
              title="Skip — the agent proceeds without the secret"
              className={`rounded-sm border border-[var(--border)] ${CONTROL_PAD} ${EYEBROW} text-[var(--text-secondary)] hover:border-ost-straw hover:text-[var(--text-primary)] disabled:cursor-wait disabled:opacity-60`}
            >
              Skip
            </button>
          )}
        </div>
      </form>
    </section>
  );
}
