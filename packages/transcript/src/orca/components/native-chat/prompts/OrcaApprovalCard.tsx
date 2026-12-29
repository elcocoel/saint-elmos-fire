// Ported from stablyai/orca @ ccd4592:
//   src/renderer/src/components/native-chat/prompts/NativeChatApprovalCard.tsx (an agent's request for approval: a
//     bordered card with the shield and the request's title, its detail in code type, then the request's own options
//     as buttons, the first drawn as the primary)
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes (the approval card in the current card language, the one between-agent messages use):
//   - Its box, title, facts, detail and buttons are the shared parts (RequestCard.tsx).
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
//     stays Fire's), the detail's preview fold (the detail block scrolls instead, as the tool run's command does), i18n.
//   - What Orca 1.4.315's card says beside the title, in its order (native-chat-approval-request.ts): the description, the
//     reason, the path it needs, then the plan and its file, the page to open (a link), or the call: a command as the plain
//     line with its other arguments under it, anything else as "name: value" lines (RequestDetail).
//   - A request to open a page (a sign-in an agent's server asks for) has Orca's two choices. The one that opens it does so
//     first and answers after, as Orca's does on the computer and on the phone, and can't be pressed without a web address.
//   - A request that says which files it would change draws them as diffs over the detail (OrcaPlannedChanges).
//   - A plan is drawn as an answer in the chat is, with Fire's MarkdownView, whole and without the code box.
//   - Orca's line for the user's own words (1.4.315), "what to change" on a plan and "what to do instead" on any other
//     request, in Fire's question field and on a row of its own over the choices: Enter sends the words with the choice that says no, Escape clears them, and
//     while there are any that choice and Cancel are the only buttons. A choice that wants words puts the cursor there.
//   - The rest of a double-click that began on another request does nothing here: the next request takes the answered one's
//     place at once, and the user has not read it.
//   - Keeps Fire's `data-widget-body="consent-approval"` and `data-consent-choice` marks, so what finds Fire's card
//     (the e2e) finds this one.
'use client';

import { useLayoutEffect, useRef, useState } from 'react';
import { ShieldWarning, X } from '@phosphor-icons/react';
import { openLink } from '@elmo/ui/open-link';
import {
  consentApprovalOptions,
  type ConsentApprovalChoice,
  type ConsentApprovalRequest,
} from '@/shared/conversation-widgets/ConsentApprovalWidget';
import { MarkdownView } from '@/shared/transcript-widgets/MarkdownView';
import { OrcaPlannedChanges } from '../OrcaEditDiff';
import { shownByDiffs, type ApprovalRequest } from '../../../shared/native-chat-approval-request';
import type { DeclineWords, PlannedChange } from '../../../shared/native-chat-edit-diff';
import { InteractionSubmissionGate } from '@/shared/conversation-widgets/interaction-submission';
import { RequestActions, RequestButton, RequestDetail, RequestFact, RequestNote, RequestPlan, RequestWords, TranscriptRequestCard } from './RequestCard';

const NO_CHOICES =
  'Can’t be answered here. Answer in the app, or press Stop';

/** Orca's choice that opens the page, by id. */
const OPEN = 'open';

/** Orca's host takes this many characters (APPROVAL_DECLINE_WORDS_MAX_LENGTH). */
const WORDS_MAX_LENGTH = 16 * 1024;
/** What is typed on a card and not sent yet, by request: a card drawn again (another pane, another tab) still has it. */
const typed = new Map<string, string>();
/** Where the cursor was in a line that has just gone. A press on the line of a pane without the focus gives that pane the
 *  focus, which draws its card anew: the new line takes the cursor over, unless the user went elsewhere meanwhile. */
let left: { request: string; from: number; to: number; at: number } | null = null;
const LEFT_FOR_MS = 3000;

/** The request's title and the detail worth showing under it (see the header: Fire's engine mapping). */
export function approvalCardText(consent: ConsentApprovalRequest): { title: string; detail: string | null } {
  const title = consent.command.trim() || consent.description.trim() || 'Approval needed';
  const detail = consent.description.trim();
  return { title, detail: detail && detail !== title ? detail : null };
}

export function OrcaApprovalCard({
  consent,
  request = null,
  changes = [],
  plan = null,
  words = null,
  onAnswer,
  onWords,
  onCancel,
}: {
  consent: ConsentApprovalRequest;
  /** What its app says of it beside the title and the detail (`approvalRequest`). */
  request?: ApprovalRequest | null;
  /** The files this would change, when its app says so: drawn open, so the user sees them before the answer. */
  changes?: readonly PlannedChange[];
  /** The plan it waits with (`pendingPlan`), in place of the detail. */
  plan?: string | null;
  /** The choice the user's own words go with (`declineWords`); the line is drawn when `onWords` takes them. */
  words?: DeclineWords | null;
  onAnswer: (choice: ConsentApprovalChoice) => Promise<void> | void;
  onWords?: (choice: ConsentApprovalChoice, words: string) => Promise<void>;
  onCancel?: () => Promise<void>;
}) {
  const [submitting, setSubmitting] = useState(false);
  const [text, setText] = useState(() => typed.get(consent.requestId) ?? '');
  const line = useRef<HTMLTextAreaElement>(null);
  const gate = useRef(new InteractionSubmissionGate());
  const options = consentApprovalOptions(consent);
  const takesWords = !!(words && onWords);
  const said = takesWords ? text.trim() : '';
  const shown = approvalCardText(consent);
  const page = request?.page ?? null;
  const asksPage = !!request?.asksPage;
  const call = request?.command ?? (changes.some((change) => change.path === shown.detail) ? null : shown.detail);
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

  useLayoutEffect(() => {
    const field = line.current;
    if (!field) return;
    const page = field.ownerDocument;
    if (left?.request === consent.requestId) {
      if (performance.now() - left.at < LEFT_FOR_MS && page.activeElement === page.body) {
        field.focus({ preventScroll: true });
        field.setSelectionRange(left.from, left.to);
      }
      left = null;
    }
    return () => {
      if (page?.activeElement === field) left = { request: consent.requestId, from: field.selectionStart, to: field.selectionEnd, at: performance.now() };
    };
  }, [consent.requestId, takesWords]);

  function write(next: string) {
    if (next) typed.set(consent.requestId, next);
    else typed.delete(consent.requestId);
    setText(next);
  }

  function clear() {
    write('');
    line.current?.focus();
  }

  const sendWords = () => submit(async () => {
    await onWords!(words!.optionId, said);
    typed.delete(consent.requestId);
  });

  return (
    <TranscriptRequestCard data-widget-body="consent-approval" asks={consent.requestId} whole title={shown.title} mark={<ShieldWarning />}
      end={onCancel && <button className="fm-transcript-action" type="button" aria-label="Cancel request" title="Cancel request"
        disabled={submitting} onClick={() => void submit(onCancel)}><X aria-hidden /></button>}
      answers={<>
        {takesWords ? (
          <RequestWords line={line} ask={plan ? 'What to change…' : 'Do this instead…'} value={text} maxLength={WORDS_MAX_LENGTH} disabled={submitting}
            onText={write}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return;
              if (event.key === 'Escape' && text) {
                event.preventDefault();
                event.stopPropagation();
                write('');
              } else if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault();
                if (said) void sendWords();
              }
            }} />
        ) : null}
        {said ? (
          <RequestActions data-surface-human-only="">
            <RequestButton primary data-consent-choice={words!.optionId} disabled={submitting} onClick={() => void sendWords()}>
              {submitting ? 'Answering…' : plan ? 'Send and keep planning' : 'Deny and send'}
            </RequestButton>
            <RequestButton disabled={submitting} onClick={clear}>Cancel</RequestButton>
          </RequestActions>
        ) : options.length > 0 ? (
          <RequestActions data-surface-human-only="">
            {options.map((option) => {
              const primary = option.value === primaryValue;
              const opens = asksPage && option.value === OPEN;
              return (
                <RequestButton
                  key={option.value}
                  primary={primary}
                  data-consent-choice={option.value}
                  title={option.detail}
                  disabled={submitting || (opens && !page)}
                  onClick={() => (takesWords && words!.wanted && option.value === words!.optionId
                    ? line.current?.focus() : void submit(() => {
                      if (opens) openLink(page!.href);
                      return onAnswer(option.value);
                    }))}
                >
                  {submitting && primary ? 'Answering…' : option.label}
                </RequestButton>
              );
            })}
          </RequestActions>
        ) : (
          <RequestNote>{NO_CHOICES}</RequestNote>
        )}
      </>}>
      {changes.length ? <OrcaPlannedChanges changes={changes} /> : null}
      {request?.description ? <RequestFact>{request.description}</RequestFact> : null}
      {request?.reason ? <RequestFact>{request.reason}</RequestFact> : null}
      {request?.access ? <RequestFact label="Needs access to:"><code>{request.access}</code></RequestFact> : null}
      {plan ? <RequestPlan><MarkdownView>{plan}</MarkdownView></RequestPlan>
        : page ? <RequestFact>{page.host}<br /><a href={page.href} target="_blank" rel="noreferrer">{page.href}</a></RequestFact>
        : request?.address ? <RequestDetail>{request.address}</RequestDetail>
        : call ? <RequestDetail drawn={shownByDiffs(changes)}>{call}</RequestDetail> : null}
      {request?.planFile ? <RequestFact label="Plan file:"><code>{request.planFile}</code></RequestFact> : null}
      {request?.others ? <RequestDetail>{request.others}</RequestDetail> : null}
    </TranscriptRequestCard>
  );
}
