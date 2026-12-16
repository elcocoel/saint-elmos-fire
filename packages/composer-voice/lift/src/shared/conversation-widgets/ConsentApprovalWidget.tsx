"use client";

import { useRef, useState } from "react";

import { InteractionSubmissionGate } from "./interaction-submission";

export type ConsentApprovalChoice = string;

/** One decision the native request offers, in the runtime's own words.
 *  `value` is an opaque id carried unchanged through the answer route. */
export interface ConsentApprovalOption {
  value: string;
  label: string;
  detail?: string;
}

/** An option whose value the consent route speaks. */
export interface RenderableConsentOption extends ConsentApprovalOption {
  value: ConsentApprovalChoice;
}

export interface ConsentApprovalRequest {
  requestId: string;
  command: string;
  description: string;
  /**
   * The decisions THIS request offers (ADR-0147 §2). Codex's MCP approval
   * offers "Allow / Allow for this session / Always allow / Cancel" only as
   * its own `_meta.persist` allows; a Hermes approval offers exactly the
   * `choices` its gateway computed; Claude offers Yes / No plus its own
   * "don't ask again" only when it proposed rules. A request that declared
   * none is shown with no buttons — Fire authors no decision on a runtime's
   * behalf.
   */
  options?: ConsentApprovalOption[];
}

export interface ConsentApprovalWidgetProps {
  consent: ConsentApprovalRequest;
  onAnswer: (choice: ConsentApprovalChoice) => Promise<void> | void;
}

/** Exactly the request's decisions, in its own order. The adapter owns validation. */
export function consentApprovalOptions(consent: ConsentApprovalRequest): RenderableConsentOption[] {
  return consent.options ?? [];
}

const EYEBROW = "font-display text-label uppercase tracking-label";
const CONTROL_PAD = "px-3 py-1.5";

/** Host-owned parked consent rendered through a neutral facts/actions contract. */
export function ConsentApprovalWidget({ consent, onAnswer }: ConsentApprovalWidgetProps) {
  const [submitting, setSubmitting] = useState(false);
  const submissionGate = useRef(new InteractionSubmissionGate());
  const options = consentApprovalOptions(consent);

  async function answer(choice: ConsentApprovalChoice) {
    if (submissionGate.current.pending) return;
    setSubmitting(true);
    try {
      await submissionGate.current.run(() => onAnswer(choice));
    } catch {
      // The host owns and renders the transport error; keep this card retryable.
    } finally {
      setSubmitting(false);
    }
  }

  // Preserve the runtime's ordering; opaque choice ids carry no inferred meaning.
  const primaryValue = options.find((option) => option.value !== "deny")?.value;

  return (
    <section
      className="border-b border-[rgb(var(--status-warning-rgb)/0.45)] bg-[rgb(var(--status-warning-rgb)/0.10)] px-6 py-3"
      data-widget-body="consent-approval"
    >
      <div className="flex items-center justify-between gap-4">
        <div className="min-w-0">
          <p className={`${EYEBROW} text-[var(--status-warning)]`}>
            Approval needed — {consent.description}
          </p>
          {consent.command && (
            <pre className="mt-1 max-h-24 overflow-x-auto whitespace-pre-wrap break-all font-mono text-xs text-[var(--text-primary)]">
              {consent.command}
            </pre>
          )}
          <p className="mt-1 font-body text-body-sm text-[rgb(var(--status-warning-rgb)/0.80)]">
            {options.length > 0
              ? "Choose a response."
              : "This runtime declared no decisions for this request. Answer it where the runtime is reachable, or stop the turn."}
          </p>
        </div>
        {options.length > 0 && (
          <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">
            {options.map((option) => {
              const isDeny = option.value === "deny";
              const isPrimary = option.value === primaryValue;
              const tone = isDeny
                ? "border border-[rgb(var(--status-error-rgb)/0.65)] text-[var(--status-error)] hover:bg-[rgb(var(--status-error-rgb)/0.10)]"
                : isPrimary
                  ? "bg-[var(--cta)] text-[var(--cta-text)] hover:bg-[var(--cta-hover)]"
                  : "border border-[var(--border)] text-[var(--text-primary)] hover:bg-ost-fog";
              return (
                <button
                  key={option.value}
                  type="button"
                  disabled={submitting}
                  data-consent-choice={option.value}
                  title={option.detail}
                  onClick={() => void answer(option.value)}
                  className={`rounded-sm ${CONTROL_PAD} ${EYEBROW} disabled:cursor-wait disabled:opacity-60 ${tone}`}
                >
                  {submitting && isPrimary ? "Answering…" : option.label}
                </button>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
}
