// Ported from stablyai/orca @ ccd4592:
//   src/renderer/src/components/native-chat/prompts/NativeChatApprovalCard.tsx (an agent's request for approval: a
//     bordered card with the shield and the request's title, its detail in code type, then the request's own options
//     as buttons, the first drawn as the primary)
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes (the approval card in the current card language, the one between-agent messages use):
//   - Drawn in the inter-agent card's language (.fm-agent-card and its head, native-chat-notices.css): the same edge,
//     radius, fill and type; the shield sits in the card's round avatar slot. Phosphor ShieldWarning for lucide's
//     ShieldQuestion (Phosphor has no question shield). Tokens only (fm-approval-* in native-chat-notices.css).
//   - It draws Fire's consent request and keeps Fire's consent card's behaviour (ConsentApprovalWidget.tsx, lifted,
//     unchanged): exactly the request's choices in its order, each answer through one submission gate (no second
//     answer while one is on its way; a failed answer leaves the card to answer again), the primary reads
//     "Answering…" meanwhile, a choice's detail is its tooltip, and a request that declared no choices says so. The
//     primary is Fire's (the first choice that is not "deny"), which is Orca's first option whenever deny is not first.
//   - Fire's engine fills Fire's request from Orca's approval (engine/fire_engine/app.py `_consent_card`): `command`
//     carries Orca's title ("Run a command?") and `description` its detail (the command line), or the title again.
//     So the title is `command`, and the detail is `description` when it says something else.
//   - Not ported: the cancel and collapse controls, Escape and the focus hand-off (Fire's card has none; behaviour
//     stays Fire's), the reason and needed-path lines (Fire's request does not carry them), the
//     detail's preview fold (the detail block scrolls instead, as the tool run's command does), i18n.
//   - A request that says which files it would change draws them as diffs over the detail (OrcaPlannedChanges).
//   - A plan is drawn as an answer in the chat is, with Fire's MarkdownView, whole and without the code box.
//   - Keeps Fire's `data-widget-body="consent-approval"` and `data-consent-choice` marks, so what finds Fire's card
//     (the e2e) finds this one.
'use client';

import { TranscriptBox } from '../TranscriptBox';

import { useRef, useState } from 'react';
import { ShieldWarning, X } from '@phosphor-icons/react';
import {
  consentApprovalOptions,
  type ConsentApprovalChoice,
  type ConsentApprovalRequest,
} from '@/shared/conversation-widgets/ConsentApprovalWidget';
import { MarkdownView } from '@/shared/transcript-widgets/MarkdownView';
import { OrcaPlannedChanges } from '../OrcaEditDiff';
import type { PlannedChange } from '../../../shared/native-chat-edit-diff';
import { InteractionSubmissionGate } from '@/shared/conversation-widgets/interaction-submission';

const NO_CHOICES =
  'This runtime declared no decisions for this request. Answer it where the runtime is reachable, or stop the turn.';

/** The request's title and the detail worth showing under it (see the header: Fire's engine mapping). */
export function approvalCardText(consent: ConsentApprovalRequest): { title: string; detail: string | null } {
  const title = consent.command.trim() || consent.description.trim() || 'Approval needed';
  const detail = consent.description.trim();
  return { title, detail: detail && detail !== title ? detail : null };
}

export function OrcaApprovalCard({
  consent,
  changes = [],
  plan = null,
  onAnswer,
  onCancel,
}: {
  consent: ConsentApprovalRequest;
  /** The files this would change, when its app says so: drawn open, so the user sees them before the answer. */
  changes?: readonly PlannedChange[];
  /** The plan it waits with (`pendingPlan`), in place of the detail. */
  plan?: string | null;
  onAnswer: (choice: ConsentApprovalChoice) => Promise<void> | void;
  onCancel?: () => Promise<void>;
}) {
  const [submitting, setSubmitting] = useState(false);
  const gate = useRef(new InteractionSubmissionGate());
  const options = consentApprovalOptions(consent);
  const { title, detail } = approvalCardText(consent);
  // Fire's primary: the runtime's order, opaque ids, and never the deny.
  const primaryValue = options.find((option) => option.value !== 'deny')?.value;

  async function submit(action: () => Promise<void> | void) {
    if (gate.current.pending) return;
    setSubmitting(true);
    try {
      await gate.current.run(action);
    } catch {
      // The host owns and renders the transport error; the card stays to answer again.
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <TranscriptBox>
      <div className="fm-agent-card fm-approval-card" role="group" aria-label={title} data-widget-body="consent-approval">
        <div className="fm-agent-card-head fm-approval-head">
          <span className="fm-agent-card-avatar" aria-hidden="true">
            <ShieldWarning />
          </span>
          <p className="fm-approval-title">{title}</p>
          {onCancel && <button className="fm-transcript-action" type="button" aria-label="Cancel request" title="Cancel request"
            disabled={submitting} onClick={() => void submit(onCancel)}><X aria-hidden /></button>}
        </div>
        <div className="fm-agent-card-body fm-approval-body">
          {changes.length ? <OrcaPlannedChanges changes={changes} /> : null}
          {plan ? <div className="fm-approval-plan"><MarkdownView>{plan}</MarkdownView></div>
            : detail && !changes.some((change) => change.path === detail) ? <pre className="fm-approval-detail">{detail}</pre> : null}
          {options.length > 0 ? (
            <div className="fm-approval-actions" data-surface-human-only="">
              {options.map((option) => {
                const primary = option.value === primaryValue;
                return (
                  <button
                    key={option.value}
                    type="button"
                    className="fm-approval-button"
                    data-primary={primary ? 'true' : undefined}
                    data-consent-choice={option.value}
                    title={option.detail}
                    disabled={submitting}
                    onClick={() => void submit(() => onAnswer(option.value))}
                  >
                    {submitting && primary ? 'Answering…' : option.label}
                  </button>
                );
              })}
            </div>
          ) : (
            <p className="fm-approval-note">{NO_CHOICES}</p>
          )}
        </div>
      </div>
    </TranscriptBox>
  );
}
