// fire host file. A chat's queued messages, and anything else about its state, were invisible unless its pane was
// selected; in a split, every pane shows its chat's state, the selected one or not.
//
// Orca (stablyai/orca @ ccd4592, the build of the installed 1.4.255) draws every split pane's whole chat
// (StructuredAgentSessionPaneOverlayLayer → NativeChatView): its queued cards, the approval or question card, the
// background tasks and the composer, in an unfocused pane too, only dimmed to UNFOCUSED_SPLIT_GROUP_OPACITY (0.95). A
// press anywhere in an unfocused pane focuses it (RetainedPaneHost's onPointerDown) and goes on to the control, which acts
// on that pane's own chat. Quieter there: a prompt card takes keyboard focus only in the focused pane, and the chord
// steers only the focused pane's head card (its composer).
//
// Fire's watched pane (ChatFloor.tsx WatchedPane) drew only the transcript. This is the rest of its chat's state, from its
// own watch feed (engine/fire_engine/watch.py), drawn with the live pane's own pieces:
//   - WatchedPaneFoot, the transcript's foot as the live pane has it: Orca's approval card (OrcaApprovalCard, the
//     oldest approval Orca still waits on, as Orca shows prompts[0]), then Orca's queued cards (OrcaQueuedMessageList);
//     each answers through the engine's card routes for this chat (engine/fire_engine/queue_routes.py), never the live
//     chat's view model;
//   - PaneAttentionRow, Fire's attention row for what this pane's controls were refused.
// Not here, by Fire's design rather than Orca's: the composer and its Stop (Fire keeps one dock, on the focused pane's
// chat), the queue's chord (the focused pane's composer), and a card's Edit and drag reorder: a click in this pane
// focuses it (TabGroupPanel), so it turns live at once and the live list edits and reorders; a one-click action (Steer,
// Delete, Resume, an approval's choice) has gone to this chat by then.
'use client';

import type { LiveRequest } from '@elmo/orca-client/chat-requests';
import { useCopyFailure } from './copy-failure';
import { cancelRequest } from './LiveChatControls';
import { NoticeLine } from '@elmo/ui/NoticeLine';
import { useMemo, useRef } from 'react';
import { queueAction, type ChatQueue, type ItemView } from '@elmo/orca-client/companion-api';
import type { ConsentApprovalRequest } from '@/shared/conversation-widgets/ConsentApprovalWidget';
import { OrcaApprovalCard } from '@elmo/transcript/orca/components/native-chat/prompts/OrcaApprovalCard';
import { approvalRequest } from '@elmo/transcript/orca/shared/native-chat-approval-request';
import { declineWords, pendingPlan, plannedChanges } from '@elmo/transcript/orca/shared/native-chat-edit-diff';
import { OrcaQueuedMessageList } from '@elmo/transcript/orca/components/native-chat/queue/OrcaQueuedMessageList';
import { useOrcaQueuedMessages } from '@elmo/transcript/orca/components/native-chat/queue/use-orca-queued-messages';

/** The live pane's words for a queue write that failed (useSwitchBoardVM's QUEUE_WRITE_FAILED). */
export const WATCHED_QUEUE_FAILED = {
  send: 'Not sent',
  delete: 'Not deleted',
  resume: 'Still paused',
} as const;
const APPROVAL_FAILED = 'Answer not sent';

/** The oldest approval Orca still waits on in this chat (its actionable prompts), as Fire's consent request. */
export function watchedApproval(items: readonly ItemView[], actionable: readonly string[]): ConsentApprovalRequest | null {
  const waiting = new Set(actionable);
  const parked = items
    .filter((item) => item.kind === 'approval' && waiting.has(item.itemId) && (item.approval?.state ?? 'pending') === 'pending')
    .sort((a, b) => (a.sequence ?? 0) - (b.sequence ?? 0))[0];
  if (!parked) return null;
  // The engine's mapping for the live card (app.py _consent_card): the title, and the detail or the title again.
  const title = parked.approval?.title ?? '';
  return {
    requestId: parked.itemId,
    command: title,
    description: parked.approval?.detail || title,
    options: (parked.approval?.options ?? []).map((option) => ({ value: option.id, label: option.label })),
  };
}

/** `unsent`: the answer went, and the words that should follow it didn't; why. */
export type WatchedAnswer = Readonly<{ ok: true; unsent?: string }> | Readonly<{ ok: false; error: string }>;

async function said(response: Response, fallback: string): Promise<WatchedAnswer> {
  const body = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  if (response.ok && body?.ok !== false) return typeof body?.unsent === 'string' ? { ok: true, unsent: body.unsent } : { ok: true };
  const error = typeof body?.error === 'string' && body.error.trim() ? body.error : fallback;
  return { ok: false, error };
}

/** An approval's choice for this chat, with the user's `words` when they wrote any: the engine's approval route (Orca's
 *  respondToApproval, the item's revision). */
export async function answerWatchedApproval(chat: string, itemId: string, optionId: string, words?: string): Promise<WatchedAnswer> {
  try {
    const response = await fetch(`/api/chats/${encodeURIComponent(chat)}/approvals/${encodeURIComponent(itemId)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ optionId, ...(words ? { words } : {}) }),
    });
    return await said(response, APPROVAL_FAILED);
  } catch {
    return { ok: false, error: APPROVAL_FAILED };
  }
}

/** This pane's own errors, as a line (ChatFloor's AttentionRow). */
export function PaneAttentionRow({ error, onDismiss }: { error: string | null; onDismiss: () => void }) {
  const copy = useCopyFailure(error);
  return error ? <NoticeLine tone="error" className="fm-attention-line" onCopy={copy} onClose={onDismiss}>{error}</NoticeLine> : null;
}

/** Orca's queued cards for this chat, each action through the engine's card routes for it. */
function WatchedQueue({ sessionId, queue, working, onError }: {
  sessionId: string;
  queue: ChatQueue;
  working: boolean;
  onError: (error: string | null) => void;
}) {
  const report = useRef(onError);
  report.current = onError;
  const actions = useMemo(() => {
    const write = async (action: 'send' | 'delete' | 'resume', messageId?: string): Promise<boolean> => {
      try {
        const result = await queueAction(sessionId, action, messageId);
        if (result.ok) {
          report.current(null);
          return true;
        }
        report.current(result.error);
      } catch {
        report.current(WATCHED_QUEUE_FAILED[action]);
      }
      return false;
    };
    return {
      send: (messageId: string) => write('send', messageId),
      remove: (messageId: string) => write('delete', messageId),
      resume: () => write('resume'),
      notice: (text: string) => report.current(text),
    };
  }, [sessionId]);
  const controller = useOrcaQueuedMessages({ enabled: true, queue, isWorking: working, actions });
  return <OrcaQueuedMessageList controller={controller} />;
}

/**
 * The watched pane's transcript foot: the approval this chat waits on, then its queued cards (the live pane's order,
 * ChatFloor.tsx LivePane). The queue's live region stays mounted while nothing waits, as the live pane's does, so the
 * first card is announced.
 */
export function WatchedPaneFoot({ sessionId, queue, working, items, actionable, requests, onWords, onError }: {
  sessionId: string;
  queue: ChatQueue;
  working: boolean;
  items: readonly ItemView[];
  actionable: readonly string[];
  requests?: readonly LiveRequest[];
  /** The way for the words beside a no (ChatFloor's, the live pane's too). */
  onWords?: (itemId: string, optionId: string, words: string) => Promise<void>;
  onError: (error: string | null) => void;
}) {
  const approval = useMemo(() => watchedApproval(items, actionable), [items, actionable]);
  const pending = requests?.find((request) => request.itemId === approval?.requestId && request.body.kind === 'approval');
  return (
    <>
      {approval ? (
        <OrcaApprovalCard
          key={approval.requestId}
          consent={approval}
          request={approvalRequest(items, approval.requestId)}
          changes={plannedChanges(items, approval.requestId)}
          plan={pendingPlan(items, approval.requestId)}
          words={declineWords(items, approval.requestId)}
          onWords={onWords && ((choice, words) => onWords(approval.requestId, choice, words))}
          onCancel={pending ? async () => {
            try { await cancelRequest(sessionId, pending)(); }
            catch (error) { onError(error instanceof Error ? error.message : APPROVAL_FAILED); throw error; }
          } : undefined}
          onAnswer={async (choice) => {
            const answer = await answerWatchedApproval(sessionId, approval.requestId, choice);
            onError(answer.ok ? null : answer.error);
            // The card's own gate keeps it to answer again (OrcaApprovalCard: a failed answer leaves the card).
            if (!answer.ok) throw new Error(answer.error);
          }}
        />
      ) : null}
      <WatchedQueue sessionId={sessionId} queue={queue} working={working} onError={onError} />
    </>
  );
}
