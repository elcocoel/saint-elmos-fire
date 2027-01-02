// Ported from stablyai/orca @ ccd4592:
//   src/shared/agent-session/view/structured-agent-session-queued-cards.ts (the queued card's hold, its line,
//     when it steers, the head card the chord steers, the alternate send, the paused header's Resume)
//   src/renderer/src/components/native-chat/queue/NativeChatQueuedMessageCard.tsx (queuedMessageCardCaption,
//     queuedMessageCardSendNow: the caption and the Steer/Send words)
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes:
//   - Orca's English defaults in place of its i18n keys.
//   - No journal submissions reach the page, so Orca's hand-off filter (a card hidden once its submission is
//     live) has nothing to read: a card leaves when the engine's next `chat_queue` frame no longer holds it.
//     Orca's pending "sending" cards (this pane's sends without a host record yet) are not drawn either: the
//     engine answers a send only after Orca has the card.
//   - A returned card's caption reads Orca's typed fact and legacy markers directly (the rejection classifier
//     and failure sentences are Orca's, cut to the kinds a queued card can carry); an unknown reason is shown
//     as the sentence it is, as Orca does.
//   - An image-only card's line counts its images in Orca's words ("1 image" / "N images"); image names come
//     with the attachments track.
//   - `appSteers`: another app's chat that can't take words into a running turn keeps Orca's Steer off its cards.
//   - A queued automation run (Orca 1.4.309, the same file :172-186, :193, :211) reads its run and its editable
//     text through Orca's lifted readers in @elmo/orca-chat (automation-run-card.ts).
import { withoutPointedNotes } from './native-chat-text-attachment-references';
import { queuedAutomationRunName, queuedMessageNotEditable } from '@elmo/orca-chat/generated/chat.js';
import {
  agentMessageDisplayText,
  readAgentMessageSource,
  type AgentMessageSource,
} from './agent-message-presentation';
import type { ChatQueue, QueuedMessage, QueuePause } from '@elmo/orca-client/companion-api';

export type QueuedMessageCardHold =
  /** Plainly queued, also behind an open question: the question already says the agent waits. */
  | 'turn'
  /** The header owns queue-wide pause wording; answering a prompt does not resume draining. */
  | 'queue-paused'
  | 'paused'
  | 'returned'
  /** Disable actions until the host replaces this sending card under the same id. */
  | 'sending';

export type QueuedMessageCard = {
  messageId: string;
  position: number;
  text: string;
  displayText?: string;
  /** How many images the draft carries. */
  imageCount?: number;
  state: 'waiting' | 'returned';
  hold: QueuedMessageCardHold;
  /** Visible unheld waiting work. */
  resumeEligible?: true;
  /** A conversation command such as /compact: it never steers into a running turn. */
  command?: true;
  /** The host refuses an edit (a command, an automation's run), so no Edit is offered. */
  notEditable?: true;
  /** A card nothing takes into a running turn (a command; any card of an app that can't steer): it offers no send until the agent is idle. */
  waitsForAgent?: true;
  pausedReason?: string;
  returnedReason?: string | null;
  returnedRejection?: { kind: string };
  from?: AgentMessageSource;
  /** An automation's run, never the viewer's own message. */
  automationRun?: true;
};

/** The draft could not be converted into a send; an explicit Send retries it. */
export const QUEUED_MESSAGE_PAUSED_SEND_FAILED = 'send_failed';

type Blocks = NonNullable<QueuedMessage['body']['blocks']>;

export function queuedMessageCardText(body: QueuedMessage['body']): string {
  return (body.blocks ?? []).flatMap((block) => (block.type === 'text' && typeof block.text === 'string' ? [block.text] : [])).join('\n');
}

function imageCount(blocks: Blocks): number {
  return blocks.filter((block) => block.type === 'image-ref').length;
}

/** Host: a queued message's words as the person gave them; what they pointed at on a page is one of its pictures. */
export function queuedMessageOwnWords(body: QueuedMessage['body'], words: string): string {
  return imageCount(body.blocks ?? []) > 0 ? withoutPointedNotes(words) : words;
}

/** Orca's cards in queue order: each message's hold, its words, and who sent it when another agent did. */
export function projectQueuedMessageCards(
  queuedMessages: readonly QueuedMessage[] | null | undefined,
  session: { queuePaused?: boolean; agentWorking?: boolean; appSteers?: boolean },
): QueuedMessageCard[] {
  const ordered = [...(queuedMessages ?? [])].sort((left, right) => left.position - right.position);
  return ordered.map((message) => {
    const resumeEligible = message.state === 'waiting' && !message.paused;
    const hold: QueuedMessageCardHold =
      message.state === 'returned'
        ? 'returned'
        : message.paused
          ? 'paused'
          : session.queuePaused
            ? 'queue-paused'
            : 'turn';
    const blocks: Blocks = message.body.blocks ?? [];
    const from = readAgentMessageSource(message.body.from);
    const images = imageCount(blocks);
    // A queued automation run reads as its automation, never as the owner's prompt.
    const runName = queuedAutomationRunName(message.body);
    return {
      messageId: message.messageId,
      position: message.position,
      text: queuedMessageOwnWords(message.body, queuedMessageCardText(message.body)),
      ...(runName !== null
        ? { displayText: runName }
        : from
          ? { displayText: agentMessageDisplayText(blocks, from) ?? queuedMessageCardText(message.body) }
          : {}),
      ...(images > 0 ? { imageCount: images } : {}),
      state: message.state,
      hold,
      ...(resumeEligible ? { resumeEligible: true as const } : {}),
      ...(queuedMessageNotEditable(message.body) ? { notEditable: true as const } : {}),
      ...(message.body.command !== undefined ? { command: true as const } : {}),
      ...(session.agentWorking && (message.body.command !== undefined || session.appSteers === false) ? { waitsForAgent: true as const } : {}),
      ...(message.pausedReason !== undefined ? { pausedReason: message.pausedReason } : {}),
      ...(message.returnedReason !== undefined ? { returnedReason: message.returnedReason } : {}),
      ...(message.returnedRejection !== undefined ? { returnedRejection: message.returnedRejection } : {}),
      ...(from ? { from } : {}),
      ...(runName !== null ? { automationRun: true as const } : {}),
    };
  });
}

/** The cards of one `chat_queue` frame. */
export function queuedCardsOf(queue: ChatQueue, agentWorking: boolean, appSteers = true): QueuedMessageCard[] {
  return projectQueuedMessageCards(queue.queuedMessages, { agentWorking, appSteers, queuePaused: queue.queuePause !== null });
}

/** A send's alternate (Cmd/Ctrl+Enter) does the other thing, only while the agent works and no Stop is ending its turn. */
export function structuredAgentSessionFollowUpsQueue(
  followUpsQueue: boolean,
  send: { alternate?: boolean; isWorking: boolean; stopping: boolean },
): boolean {
  return send.alternate && send.isWorking && !send.stopping ? !followUpsQueue : followUpsQueue;
}

/** A returned card, or one whose own send failed, needs the person; the rest wait their turn. */
export function queuedMessageCardNeedsAttention(card: Pick<QueuedMessageCard, 'state' | 'pausedReason'>): boolean {
  return card.state === 'returned' || card.pausedReason === QUEUED_MESSAGE_PAUSED_SEND_FAILED;
}

/** Offer Resume only while the queue pause holds a card it could actually send. */
export function queuedMessagesQueuePause(
  cards: readonly QueuedMessageCard[],
  queuePause: QueuePause | null,
): QueuePause | null {
  return cards.some((card) => card.resumeEligible) ? queuePause : null;
}

/** Steer moves turn-waiting cards mid-turn, even during queue pause; returned/individually held cards use Send, commands never steer. */
export function queuedMessageCardSteers(card: QueuedMessageCard): boolean {
  return card.hold !== 'paused' && card.hold !== 'returned' && !card.command;
}

/** The card Cmd/Ctrl+Shift+Enter steers: the head only, never one behind it. */
export function headSteerableQueuedMessageCard(cards: readonly QueuedMessageCard[]): QueuedMessageCard | null {
  const head = cards[0];
  return head && head.hold !== 'sending' && !head.waitsForAgent && queuedMessageCardSteers(head) ? head : null;
}

/** The card's line: its text, or for a card of images alone, their count. */
export function queuedMessageCardLine(card: Pick<QueuedMessageCard, 'text' | 'imageCount' | 'displayText'>): string {
  const images = card.imageCount ?? 0;
  const text = card.displayText ?? card.text;
  if (text.trim() || images === 0) return text;
  return images === 1 ? '1 image' : `${images} images`;
}

// Orca's legacy rejection markers (structured-agent-session-dispatch-rejection.ts) and the kinds a returned card reads.
const DISPATCH_REJECTED_WRITE_FAILED = 'provider_write_failed';
const LEGACY_MARKER_KINDS: ReadonlyMap<string, string> = new Map([
  ['provider_cancelled_before_start', 'cancelled'],
  ['host_restarted_before_delivery', 'hostRestarted'],
  ['provider_closed_before_delivery', 'chatClosed'],
  ['claude structured dispatch queue is full', 'queueFull'],
  ['codex structured dispatch queue is full', 'queueFull'],
  ['not_delivered', 'notDelivered'],
]);
// agent-session-write-notice-copy.ts
const NOT_DONE_SEND = 'Your message was not sent.';
const UNREACHABLE = "Orca couldn't reach the agent.";

function rejectionKind(reason: string | null, rejection: { kind: string } | undefined): string | undefined {
  if (rejection && typeof rejection.kind === 'string') return rejection.kind;
  if (reason === DISPATCH_REJECTED_WRITE_FAILED || reason?.startsWith(`${DISPATCH_REJECTED_WRITE_FAILED}: `)) return 'writeFailed';
  return reason === null ? undefined : LEGACY_MARKER_KINDS.get(reason);
}

/** A returned card's words: a Stop withdrawal is not a send failure; the card's own Send is the retry. */
export function queuedMessageReturnedNotice(
  card: Pick<QueuedMessageCard, 'returnedReason' | 'returnedRejection'>,
): 'withdrawn' | string | null {
  const reason = card.returnedReason ?? null;
  const rejection = card.returnedRejection;
  // Saved uncertainty keeps its card and actions without a delivery warning.
  if (rejection?.kind === 'unconfirmed') return null;
  const kind = rejectionKind(reason, rejection);
  if (kind === 'cancelled') return 'withdrawn';
  if (kind === 'writeFailed') return `${UNREACHABLE} ${NOT_DONE_SEND}`;
  if (kind !== undefined || reason === null) return NOT_DONE_SEND;
  // Legacy markers need user-facing copy; other reasons are sentences intended for display.
  return reason;
}

/** The visible caption under the text; the default waiting hold needs none. */
export function queuedMessageCardCaption(card: QueuedMessageCard): string | null {
  switch (card.hold) {
    case 'returned': {
      const notice = queuedMessageReturnedNotice(card);
      if (notice === null) return null;
      return notice === 'withdrawn' ? 'Stopped before it was sent' : notice;
    }
    case 'paused':
      // Localize known pause markers; unknown newer-host markers fall back to a plain pause.
      if (card.pausedReason === QUEUED_MESSAGE_PAUSED_SEND_FAILED) {
        // Its Send shows only while the agent is idle; the words match what is on the card.
        return card.waitsForAgent
          ? "Couldn't send — press Send to retry once the agent finishes."
          : "Couldn't send — press Send to retry.";
      }
      return 'Paused';
    case 'sending':
      return 'Sending…';
    case 'turn':
    case 'queue-paused':
      // Plainly queued; a paused queue's header row carries the why.
      return null;
  }
}

/** Steer's or Send's label and tooltip: Steer only into a turn that is running (`queuedMessageCardSteers`). */
export function queuedMessageCardSendNow(
  card: QueuedMessageCard,
  agentWorking: boolean,
): { steers: boolean; label: string; hint: string } {
  if (!agentWorking || !queuedMessageCardSteers(card)) {
    return { steers: false, label: 'Send', hint: 'Send this message now' };
  }
  return { steers: true, label: 'Steer', hint: 'Submit without interrupting the model' };
}
