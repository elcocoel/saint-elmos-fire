// A coordinator chat's workers' open prompts, above the composer (not in it), as Orca 1.4.309 pins them.
// Ported from stablyai/orca @ v1.4.309 (MIT License, Copyright (c) 2026 Lovecast Inc., THIRD-PARTY-NOTICES.md):
//   src/renderer/src/components/native-chat/worker-approvals/NativeChatWorkerApprovals.tsx (the stack :70-310: newest
//     asked shown as a card under "<name> · Waiting on you", the rest queued with Show; a card folds; a short pane
//     (under 520 px) queues every prompt; the answer :134-162 with Orca's toasts; the second clock :345-356)
//   …/prompts/NativeChatApprovalCard.tsx (the card: title, detail, reason, the worker's name that opens it, Allow/Deny,
//     the countdown)
// What it says and in which order is Orca's own code (@elmo/orca-chat: approvalStack, approvalCard,
// approvalAnswerParams, approvalAnswerFailure). Changes: drawn in Fire's approval card (.fm-agent-card, OrcaApprovalCard)
// and its tokens; Orca's toasts are Fire's notices; in a short pane, Show draws the card in place of Orca's dialog;
// answered prompts' receipts (which Orca draws in the transcript) are not drawn yet.
import { useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Question } from '@phosphor-icons/react';
import { OrcaLiveContext } from '@elmo/orca-client/orca-live';
import { workerWrite } from '@elmo/orca-client/worker-writes';
import { useChatLifecycle } from '@elmo/chat-lifecycle/lifecycle-context';
import {
  approvalAnswerFailure,
  approvalAnswerParams,
  approvalCard,
  approvalStack,
  type WorkerApprovalEntry,
} from '@elmo/orca-chat/generated/chat.js';
import '@elmo/transcript/orca/native-chat-worker-dock.css';

const NO_APPROVALS: readonly WorkerApprovalEntry[] = [];
const SHORT_PANE_PX = 520; // ui-gate-ok: Orca's short-pane threshold (NativeChatWorkerApprovals.tsx:104)
const SECOND_MS = 1000; // ui-gate-ok: Orca's countdown clock (NativeChatWorkerApprovals.tsx:353)

/** A per-second clock, only while some countdown is shown. */
function useSecondClock(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), SECOND_MS);
    return () => clearInterval(timer);
  }, [active]);
  return now;
}

function ApprovalCard({ entry, now, submitting, onAnswer, onFold, onOpenWorker }: {
  entry: WorkerApprovalEntry; now: number; submitting: string | undefined;
  onAnswer: (decision: 'allow' | 'deny') => void; onFold: () => void; onOpenWorker?: () => void;
}) {
  const card = approvalCard(entry, now);
  return (
    <div className="fm-agent-card fm-approval-card" role="group" aria-label={card.title} data-worker-approval-card="">
      <div className="fm-agent-card-head fm-approval-head">
        <span className="fm-agent-card-avatar" aria-hidden="true"><Question /></span>
        <div className="fm-worker-approval-titles">
          <p className="fm-approval-title">{card.title}</p>
          <p className="fm-worker-approval-worker">
            <span>Worker · {card.worker}</span>
            {onOpenWorker ? <><span aria-hidden>·</span>
              <button type="button" className="fm-worker-approval-open" onClick={onOpenWorker}>Open worker</button></> : null}
          </p>
        </div>
        <button className="fm-worker-head-action" type="button" disabled={submitting !== undefined} onClick={onFold}>Not now</button>
      </div>
      <div className="fm-agent-card-body fm-approval-body">
        {card.detail ? <pre className="fm-approval-detail">{card.detail}</pre> : null}
        {card.decisionReason ? <p className="fm-approval-note"><strong>Reason: </strong>{card.decisionReason}</p> : null}
        <div className="fm-approval-actions">
          {card.options.map((option, index) => (
            <button key={option.send} type="button" className="fm-approval-button" data-primary={index === 0 ? 'true' : undefined}
              data-worker-approval-choice={option.send} data-surface-human-only="" disabled={submitting !== undefined}
              onClick={() => onAnswer(option.send as 'allow' | 'deny')}>
              {submitting === option.send ? 'Answering…' : option.label}
            </button>
          ))}
        </div>
        {card.countdown ? <p className="fm-approval-note">{card.countdown}</p> : null}
      </div>
    </div>
  );
}

/** The stack, for the chat in the focused pane. */
export function WorkerApprovals({ sessionId }: { sessionId: string }) {
  const stream = useContext(OrcaLiveContext);
  const lifecycle = useChatLifecycle();
  const show = lifecycle?.show;
  const approvals = (stream.workerApprovals?.[sessionId] ?? NO_APPROVALS) as readonly WorkerApprovalEntry[];
  const root = useRef<HTMLDivElement>(null);
  const [short, setShort] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [folded, setFolded] = useState<ReadonlySet<string>>(new Set());
  const [submitting, setSubmitting] = useState<ReadonlyMap<string, string>>(new Map());
  const hasApprovals = approvals.length > 0;
  useEffect(() => {
    const pane = root.current?.closest('[data-pane-id], .fm-floor-pane') ?? root.current?.parentElement;
    if (!pane || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([entry]) => setShort((entry?.contentRect.height ?? SHORT_PANE_PX) < SHORT_PANE_PX));
    observer.observe(pane);
    return () => observer.disconnect();
  }, [hasApprovals]);
  const anyCountdown = approvals.some((entry) => entry.approval.state === 'open' && entry.approval.expiresAt);
  const now = useSecondClock(anyCountdown);
  // Orca's short pane queues every prompt (all folded); Show draws the chosen one.
  const stack = useMemo(() => approvalStack(approvals, now,
    short ? new Set(approvals.map((entry) => entry.approval.approvalId)) : folded, selected), [approvals, now, short, folded, selected]);
  const { shown, queued } = stack;
  const managing = stream.crew[sessionId]?.sections.managing;
  const workerChat = (entry: WorkerApprovalEntry) => {
    const target = managing?.find((row) => row.dispatchId === entry.approval.worker.dispatchId)?.openTarget;
    return target?.kind === 'chat' ? target.sessionId : null;
  };
  const answer = (entry: WorkerApprovalEntry, decision: 'allow' | 'deny') => {
    const id = entry.approval.approvalId;
    setSubmitting((current) => new Map(current).set(id, decision));
    workerWrite('workers.answerApproval', sessionId, approvalAnswerParams(entry, decision))
      .catch((error: unknown) => {
        const code = (error as { code?: unknown } | null)?.code;
        lifecycle?.notify?.(approvalAnswerFailure(entry, typeof code === 'string' ? code : null, error instanceof Error ? error.message : String(error)));
      })
      .finally(() => setSubmitting((current) => {
        const next = new Map(current);
        next.delete(id);
        return next;
      }));
  };
  if (!stack.open.length) return null;
  return (
    <div ref={root} className="fm-worker-approvals" data-native-chat-worker-approvals="">
      {shown ? (
        <div data-native-chat-worker-approval={shown.approval.approvalId}>
          <p className="fm-worker-approvals-heading"><Question aria-hidden />
            <span>{stack.heading}</span></p>
          <ApprovalCard entry={shown} now={now} submitting={submitting.get(shown.approval.approvalId)}
            onAnswer={(decision) => answer(shown, decision)}
            onFold={() => { setFolded((current) => new Set(current).add(shown.approval.approvalId)); setSelected(null); }}
            onOpenWorker={(() => {
              const chat = workerChat(shown);
              return chat && show ? () => show(chat) : undefined;
            })()} />
        </div>
      ) : null}
      {queued.length ? (
        <>
          <p className="fm-worker-approvals-count">{stack.queuedHeading}</p>
          <div role="region" aria-label="Queued worker questions">
            {queued.map((entry) => {
              const card = approvalCard(entry, now);
              return (
                <div key={entry.approval.approvalId} className="fm-worker-approvals-queued"
                  data-native-chat-worker-question-summary={entry.approval.approvalId}>
                  <Question aria-hidden />
                  <span className="fm-worker-approvals-line">{card.queuedLine}</span>
                  <button type="button" className="fm-worker-head-action" aria-label={card.showLabel}
                    onClick={() => {
                      setSelected(entry.approval.approvalId);
                      setFolded((current) => {
                        const next = new Set(current);
                        next.delete(entry.approval.approvalId);
                        return next;
                      });
                    }}>{card.show}</button>
                </div>
              );
            })}
          </div>
        </>
      ) : null}
    </div>
  );
}
