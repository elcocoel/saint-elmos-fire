// Ported from stablyai/orca @ ccd4592:
//   src/shared/agent-session/agent-message-presentation.ts (the heading a message from another agent takes,
//     its primary sender, the sender label, whether it has a body to open)
//   src/shared/agent-session/agent-session-message-source.ts (AgentMessageSource and its one reader, the
//     senders shown and how many more)
//   src/shared/agent-session/agent-message-display-text.ts, orchestration-mail-display-text.ts and
//     src/shared/orca-dispatch-status-prompt.ts (the body: a mail notice's subject/body/payload, a Dispatch
//     task without its preamble, else the prose)
//   src/shared/structured-agent-start-projection.ts and
//     src/shared/agent-session/journal/agent-journal-creation-facts.ts (agent-start / agent-handoff items as
//     the card: the task as its body, the worker or launched agent as its sender)
//   src/renderer/src/components/native-chat/messages/rows/NativeChatAgentMessageCard.tsx (the heading words)
//   src/renderer/src/components/native-chat/messages/agent-senders/native-chat-agent-message-sender-label.ts
//     ("an agent")
//   src/shared/agent-session/agent-session-conversation-name.ts (a sender name as stored)
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes:
//   - Reads ItemView.orca.body. A message is an agent's only by its `from` (on a user-role message, where
//     Orca writes it); agent-start and agent-handoff items are the creation cards. zod is a plain reader with
//     the same salvage: malformed senders drop, an unreadable orchestration kind reads as null.
//   - An Orca session id is kept as any string (Orca checks its format; nothing here opens it).
//   - Sender labels use the name Orca recorded (its live-chat and tab lookups need Orca's store); English
//     headings, no i18n; the WeakMap caches are dropped.

import { crewStatusLabel, type LiveCrewSnapshot } from '@elmo/orca-client/crew';
import type { ItemView } from '@elmo/orca-client/companion-api';
import { hostDrawingOf, type HostCard } from './host-message-kind';
import { sliceAtCodeUnitLimit } from '@elmo/ui/orca/shared/surrogate-safe-text-slice';

// ─── The source ─────────────────────────────────────────────────────────────

/** A sender: its mailbox address, what Orca called it when it wrote, its agent and its relation. */
export type AgentMessageSender = Readonly<{
  party: Readonly<{ address: string; terminalHandle: string | null; orcaSessionId: string | null }>;
  /** What Orca called the sender when it wrote, kept for when it is gone; null when it had none. */
  name: string | null;
  /** Its agent when Orca wrote, so the card keeps its icon once the agent is gone; absent when unknown. */
  agent?: string;
  relation?: 'worker' | 'coordinator' | 'none';
  liveStatus?: string;
}>;

export type OrchestrationMailContent = Readonly<{
  subject: readonly [number, number];
  body?: readonly [number, number];
  payload?: readonly [number, number];
}>;

export type OrchestrationMailMessage = Readonly<{
  messageId: string;
  runId: string;
  from: string;
  /** Exact field ranges in the canonical text. */
  content?: OrchestrationMailContent;
}>;

/** "You have N orchestration messages": the pointer a terminal agent is typed. */
export type OrchestrationMailNotice = Readonly<{
  message: 'mail-notice';
  mailbox: string;
  dispatchId: string | null;
  messages: readonly OrchestrationMailMessage[];
  /** On Orca's item mail: the bot whose item changed (Orca v1.4.301 BotItemOwner). */
  itemOwner?: Readonly<{ botId: string; name: string }>;
}>;

/** The sender Orca's item mail names (Orca v1.4.301, shared/bots/bot-item-mail-sender.ts). */
export const BOT_ITEM_MAIL_SENDER = 'orca:items';

/** Orca's isBotItemMailSource: mail that carries only Orca's reserved item-mail sender. */
export function isBotItemMailSource(from: AgentMessageSource | undefined): boolean {
  const mail = from?.orchestration;
  return mail?.message === 'mail-notice' && mail.messages.length > 0 &&
    mail.messages.every((entry) => entry.from === BOT_ITEM_MAIL_SENDER);
}

/** A Dispatch's task, sent as the assignee's turn. */
export type OrchestrationTaskMessage = Readonly<{
  message: 'task';
  runId: string;
  taskId: string;
  dispatchId: string;
}>;

export type OrchestrationAgentMessage = OrchestrationMailNotice | OrchestrationTaskMessage;

export type AgentMessageSource = Readonly<{
  kind: 'agent';
  /** Every distinct sender of the messages it carries, in mail order. */
  senders: readonly AgentMessageSender[];
  /** Null when this build cannot read the kind a newer one wrote; the senders still stand. */
  orchestration: OrchestrationAgentMessage | null;
}>;

type Rec = Record<string, unknown>;
const isRecord = (value: unknown): value is Rec => typeof value === 'object' && value !== null && !Array.isArray(value);

const AGENT_SESSION_CONVERSATION_NAME_MAX_LENGTH = 200;
const AGENT_TYPE_MAX_LENGTH = 40;
const UNRENDERABLE_RUN = /(?:[\s\p{Cc}\p{Zl}\p{Zp}]|(?![‌‍])\p{Cf})+/gu;
const BLANK_ONLY = /^[\s‌‍]+$/u;
const LONE_SURROGATE = /[\uD800-\uDFFF]/gu;
const TRAILING_DANGLE = /[\s‌‍]+$/u;

/** A sender name as stored: bounded and flattened like a conversation name, never raw. */
export function agentMessageSenderName(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const collapsed = value.replace(LONE_SURROGATE, '').replace(UNRENDERABLE_RUN, ' ').trim();
  if (!collapsed || BLANK_ONLY.test(collapsed)) return null;
  if (collapsed.length <= AGENT_SESSION_CONVERSATION_NAME_MAX_LENGTH) return collapsed;
  const truncated = sliceAtCodeUnitLimit(collapsed, AGENT_SESSION_CONVERSATION_NAME_MAX_LENGTH).replace(TRAILING_DANGLE, '');
  return truncated || null;
}

const isRange = (value: unknown): value is readonly [number, number] =>
  Array.isArray(value) &&
  value.length === 2 &&
  value.every((n) => typeof n === 'number' && Number.isInteger(n) && n >= 0);

function readSender(value: unknown): AgentMessageSender | null {
  if (!isRecord(value) || !isRecord(value.party)) return null;
  const { address, terminalHandle, orcaSessionId } = value.party;
  if (typeof address !== 'string' || address.length === 0) return null;
  if (terminalHandle !== null && typeof terminalHandle !== 'string') return null;
  if (orcaSessionId !== null && typeof orcaSessionId !== 'string') return null;
  const agent =
    typeof value.agent === 'string' && value.agent.length > 0 && value.agent.length <= AGENT_TYPE_MAX_LENGTH
      ? value.agent
      : undefined;
  const relation =
    value.relation === 'worker' || value.relation === 'coordinator' || value.relation === 'none' ? value.relation : undefined;
  return {
    party: { address, terminalHandle, orcaSessionId },
    name: agentMessageSenderName(value.name),
    ...(agent ? { agent } : {}),
    ...(relation ? { relation } : {}),
  };
}

function readOrchestration(value: unknown): OrchestrationAgentMessage | null {
  if (!isRecord(value)) return null;
  if (value.message === 'task') {
    const { runId, taskId, dispatchId } = value;
    return typeof runId === 'string' && typeof taskId === 'string' && typeof dispatchId === 'string'
      ? { message: 'task', runId, taskId, dispatchId }
      : null;
  }
  if (value.message === 'mail-notice') {
    const { mailbox, dispatchId, messages } = value;
    if (typeof mailbox !== 'string' || (dispatchId !== null && typeof dispatchId !== 'string') || !Array.isArray(messages)) {
      return null;
    }
    const read: OrchestrationMailMessage[] = [];
    for (const mail of messages) {
      if (!isRecord(mail) || typeof mail.messageId !== 'string' || typeof mail.runId !== 'string' || typeof mail.from !== 'string') {
        return null;
      }
      const content = isRecord(mail.content) && isRange(mail.content.subject) ? mail.content : null;
      read.push({
        messageId: mail.messageId,
        runId: mail.runId,
        from: mail.from,
        ...(content
          ? {
              content: {
                subject: content.subject as readonly [number, number],
                ...(isRange(content.body) ? { body: content.body } : {}),
                ...(isRange(content.payload) ? { payload: content.payload } : {}),
              },
            }
          : {}),
      });
    }
    const owner = isRecord(value.itemOwner) ? value.itemOwner : null;
    const ownerName = owner ? agentMessageSenderName(owner.name) : null;
    const itemOwner = owner && typeof owner.botId === 'string' && owner.botId.trim() && ownerName
      ? { botId: owner.botId.trim(), name: ownerName } : undefined;
    return { message: 'mail-notice', mailbox, dispatchId, messages: read, ...(itemOwner ? { itemOwner } : {}) };
  }
  return null;
}

/** The one reader of a stored `from`: undefined (the person's) when it is absent or not an agent's at all. */
export function readAgentMessageSource(value: unknown): AgentMessageSource | undefined {
  if (!isRecord(value) || typeof value.kind !== 'string') return undefined;
  const senders = Array.isArray(value.senders)
    ? value.senders.map(readSender).filter((sender): sender is AgentMessageSender => sender !== null)
    : [];
  return { kind: 'agent', senders, orchestration: readOrchestration(value.orchestration) };
}

/** The senders a label names, and how many more it counts; one notice can carry many. */
export function agentMessageSendersShown(
  source: AgentMessageSource,
  limit = 3,
): { shown: readonly AgentMessageSender[]; more: number } {
  return { shown: source.senders.slice(0, limit), more: Math.max(0, source.senders.length - limit) };
}

export function agentMessagePrimarySender(from: AgentMessageSource): AgentMessageSender | undefined {
  return from.senders[0];
}

/** The kind the card saved, when it names one; a saved "unknown" proves nothing, so it is none. */
export function agentMessageSavedKind(sender: Pick<AgentMessageSender, 'agent'> | undefined): string | undefined {
  return sender?.agent === 'unknown' ? undefined : sender?.agent;
}

export const UNNAMED_SENDER_LABEL = 'an agent';

export function agentMessageSenderLabel(facts: {
  localChat: boolean;
  customLabel?: string | null;
  conversationName?: string | null;
  snapshotName?: string | null;
  tabLabel?: string | null;
  fallback: string;
}): string {
  return (
    (facts.localChat && (facts.customLabel?.trim() || facts.conversationName)) ||
    facts.snapshotName ||
    facts.tabLabel?.trim() ||
    facts.fallback
  );
}

/** A sender's label here: the name Orca recorded, else "an agent". */
export function agentMessageSenderDisplayName(sender: AgentMessageSender): string {
  return agentMessageSenderLabel({ localChat: false, snapshotName: sender.name, fallback: UNNAMED_SENDER_LABEL });
}

export function agentMessageCanCopy(text: string): boolean {
  return text.length > 0;
}

// ─── The heading ────────────────────────────────────────────────────────────

export type AgentMessageHeading =
  | 'started' | 'handed-off' | 'started-agent' | 'task' | 'coordinator' | 'worker' | 'item-update' | 'generic';

export const AGENT_MESSAGE_HEADING_COPY: Record<AgentMessageHeading, string> = {
  started: 'Started worker',
  'handed-off': 'Handed off to agent',
  'started-agent': 'Started agent',
  task: 'Task from coordinator',
  coordinator: 'Message from coordinator',
  worker: 'Update from worker',
  'item-update': 'Item update',
  generic: 'Message from',
};

type BodyBlock = Readonly<{ type: string; text?: string }>;

/** Takes the creation flags and the body together, so no caller can show a creation card as a plain message,
 *  a handoff as a started worker, or a handoff with no task as work handed over. */
export function agentMessageHeading(
  from: AgentMessageSource,
  creation: Readonly<{ agentStart?: boolean; agentHandoff?: boolean; blocks: readonly BodyBlock[] }>,
): AgentMessageHeading {
  if (creation.agentStart) {
    if (!creation.agentHandoff) return 'started';
    return agentMessageTranscriptText(creation.blocks, from) ? 'handed-off' : 'started-agent';
  }
  if (from.orchestration?.message === 'task') return 'task';
  // Orca's item mail names no agent: "Item update" with the to-do mark (NativeChatAgentMessageCard).
  if (isBotItemMailSource(from)) return 'item-update';
  if (from.orchestration?.message === 'mail-notice' && from.senders.length > 0) {
    if (from.senders.every((sender) => sender.relation === 'coordinator')) return 'coordinator';
    if (from.senders.every((sender) => sender.relation === 'worker')) return 'worker';
  }
  return 'generic';
}

/** The heading's words: "Message from coordinator", "Update from worker", "Started worker", … Item mail that names
 *  its bot reads "Item update, for <bot>". */
export function agentMessageHeadingText(heading: AgentMessageHeading, from?: AgentMessageSource): string {
  const owner = heading === 'item-update' && from?.orchestration?.message === 'mail-notice' ? from.orchestration.itemOwner : undefined;
  return owner ? `${AGENT_MESSAGE_HEADING_COPY['item-update']}, for ${owner.name}` : AGENT_MESSAGE_HEADING_COPY[heading];
}

// ─── The body ───────────────────────────────────────────────────────────────

function fencedPayload(text: string): string {
  let length = 3;
  for (const match of text.matchAll(/`+/g)) length = Math.max(length, match[0].length + 1);
  const fence = '`'.repeat(length);
  return `${fence}\n${text}\n${fence}`;
}

/** Historical envelopes are fixed here so later agent-instruction changes cannot change the cut. */
function historicalMailText(text: string, mail: OrchestrationMailMessage): string | undefined {
  const headerEnd = text.indexOf('\n');
  const prefix = `──── From: ${mail.from.toUpperCase()} (${mail.from})`;
  const header = text.slice(0, headerEnd);
  if (
    !header.startsWith(prefix) ||
    !/^(?: \[(?:URGENT|HIGH)\])? \((?:status|dispatch|worker_done|merge_ready|escalation|handoff|decision_gate|question|heartbeat)\) ────$/.test(
      header.slice(prefix.length),
    ) ||
    !text.startsWith('Subject: ', headerEnd + 1) ||
    !text.endsWith(`\n${'─'.repeat(60)}`)
  ) {
    return undefined;
  }
  const separatorStart = text.lastIndexOf('\n');
  const replyStart = text.lastIndexOf('\n', separatorStart - 1);
  const reply = text.slice(replyStart + 1, separatorStart);
  const match = /^\[Reply: orca(?:-dev|-ide)? orchestration reply --id (\S+)(?: --from \S+)? --body "\.\.\."\]$/.exec(reply);
  if (match?.[1] !== mail.messageId || replyStart < headerEnd + 10) return undefined;
  return text.slice(headerEnd + 1 + 'Subject: '.length, replyStart);
}

export function orchestrationMailDisplayText(
  text: string,
  mail: OrchestrationMailMessage,
  shortened: boolean,
  includePayload = true,
): string | undefined {
  if (!mail.content) return historicalMailText(text, mail);
  const parts: string[] = [];
  const limit = shortened && text.endsWith('…') ? text.length - 1 : text.length;
  let previousEnd = 0;
  for (const field of ['subject', 'body', 'payload'] as const) {
    const range = mail.content[field];
    if (!range) continue;
    const [start, end] = range;
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < previousEnd || end < start || (!shortened && end > limit)) {
      return undefined;
    }
    previousEnd = end;
    if (start >= limit || (field === 'payload' && !includePayload)) continue;
    const value = text.slice(start, Math.min(end, limit));
    if (value) parts.push(field === 'payload' ? fencedPayload(value) : value);
  }
  return parts.join('\n\n') + (shortened ? '\n\n…' : '');
}

const ORCA_DISPATCH_STATUS_PREAMBLE_PREFIX = 'You are working inside Orca, a multi-agent IDE.';
const ORCA_DISPATCH_STATUS_TASK_MARKER = '=== TASK ===';
const ORCA_DISPATCH_PROMPT_LEAD_LINE =
  'Please carry out this task from my Orca coordinator by following the brief I pasted below.';
const ORCA_DISPATCH_STATUS_SOURCE_SCAN_LIMIT = 24_576;
const PASTED_CONTENT_OPEN_TAG = '<pasted_content';
const PASTED_CONTENT_OPEN_TAG_MAX_LENGTH = 64;

function isLineBreak(code: number): boolean {
  return code === 10 || code === 13;
}

function isEcmaTrimWhitespace(code: number): boolean {
  return (
    code === 0x20 ||
    (code >= 0x09 && code <= 0x0d) ||
    code === 0xa0 ||
    code === 0x1680 ||
    (code >= 0x2000 && code <= 0x200a) ||
    code === 0x2028 ||
    code === 0x2029 ||
    code === 0x202f ||
    code === 0x205f ||
    code === 0x3000 ||
    code === 0xfeff
  );
}

function skipTrimWhitespace(value: string, from: number, scanEnd: number): number {
  let index = from;
  while (index < scanEnd && isEcmaTrimWhitespace(value.charCodeAt(index))) index++;
  return index;
}

function findOrcaDispatchPreambleStart(value: string): number {
  const scanEnd = Math.min(value.length, ORCA_DISPATCH_STATUS_SOURCE_SCAN_LIMIT);
  let start = skipTrimWhitespace(value, 0, scanEnd);
  if (value.startsWith(ORCA_DISPATCH_PROMPT_LEAD_LINE, start)) {
    start = skipTrimWhitespace(value, start + ORCA_DISPATCH_PROMPT_LEAD_LINE.length, scanEnd);
  }
  if (value.startsWith(PASTED_CONTENT_OPEN_TAG, start)) {
    const tagLength = value.slice(start, start + PASTED_CONTENT_OPEN_TAG_MAX_LENGTH).indexOf('>');
    if (tagLength === -1) return -1;
    start = skipTrimWhitespace(value, start + tagLength + 1, scanEnd);
  }
  return start + ORCA_DISPATCH_STATUS_PREAMBLE_PREFIX.length <= scanEnd &&
    value.startsWith(ORCA_DISPATCH_STATUS_PREAMBLE_PREFIX, start)
    ? start
    : -1;
}

/** A standalone === TASK === line in a multiline preamble; inline only in a single-line preview. */
function findOrcaDispatchTaskMarkerIndex(value: string): number {
  let searchFrom = 0;
  while (searchFrom < value.length) {
    const markerIndex = value.indexOf(ORCA_DISPATCH_STATUS_TASK_MARKER, searchFrom);
    if (markerIndex === -1) break;
    const markerEnd = markerIndex + ORCA_DISPATCH_STATUS_TASK_MARKER.length;
    const startsLine = markerIndex === 0 || isLineBreak(value.charCodeAt(markerIndex - 1));
    const endsLine = markerEnd === value.length || isLineBreak(value.charCodeAt(markerEnd));
    if (startsLine && endsLine) return markerIndex;
    searchFrom = markerEnd;
  }
  return value.includes('\n') || value.includes('\r') ? -1 : value.indexOf(ORCA_DISPATCH_STATUS_TASK_MARKER);
}

/** Offset into the original task input where the authored task begins. */
export function orcaDispatchTaskBodyOffset(value: string): number | undefined {
  const start = findOrcaDispatchPreambleStart(value);
  if (start === -1) return undefined;
  const scanEnd = Math.min(value.length, ORCA_DISPATCH_STATUS_SOURCE_SCAN_LIMIT);
  const scan = value.slice(start, scanEnd);
  const marker = findOrcaDispatchTaskMarkerIndex(scan);
  if (marker === -1) return undefined;
  let offset = start + marker + ORCA_DISPATCH_STATUS_TASK_MARKER.length;
  if (offset < value.length && !isLineBreak(value.charCodeAt(offset)) && (scan.includes('\n') || scan.includes('\r'))) {
    return undefined;
  }
  if (value.charCodeAt(offset) === 13) offset++;
  if (value.charCodeAt(offset) === 10) offset++;
  return offset;
}

function proseToMarkdown(blocks: readonly BodyBlock[]): string {
  return blocks
    .filter((block) => block.type === 'text' && typeof block.text === 'string' && block.text.length > 0)
    .map((block) => block.text!)
    .join('\n\n');
}

/** Display only: a mail notice's own fields, a Dispatch task's authored body; undefined for anything else. */
export function agentMessageDisplayText(
  blocks: readonly BodyBlock[],
  from?: AgentMessageSource,
  shortened = false,
  includePayload = true,
): string | undefined {
  if (from?.orchestration?.message === 'mail-notice') {
    const mail = from.orchestration.messages;
    const only = blocks[0];
    if (mail.length !== 1 || blocks.length !== 1 || only?.type !== 'text' || typeof only.text !== 'string') return undefined;
    return orchestrationMailDisplayText(only.text, mail[0]!, shortened, includePayload);
  }
  if (from?.orchestration?.message !== 'task') return undefined;
  if (blocks.some((block) => block.type !== 'text' && block.type !== 'image-ref')) return undefined;
  const texts = blocks.filter((block) => block.type === 'text');
  const text = texts.length === 1 && typeof texts[0]!.text === 'string' ? texts[0]!.text : undefined;
  const offset = text === undefined ? undefined : orcaDispatchTaskBodyOffset(text);
  return offset === undefined ? undefined : text?.slice(offset);
}

export function agentMessageTranscriptText(
  blocks: readonly BodyBlock[],
  from?: AgentMessageSource,
  shortened = false,
): string {
  return agentMessageDisplayText(blocks, from, shortened) ?? proseToMarkdown(blocks);
}

// ─── The item ───────────────────────────────────────────────────────────────

/** One card's facts: who sent it, its heading, its body. */
export type OrcaAgentMessage = Readonly<{
  id: string;
  from: AgentMessageSource;
  heading: AgentMessageHeading;
  /** "Message from coordinator", "Started worker", … */
  headingText: string;
  /** The body as markdown; '' when there is none to open. */
  text: string;
  /** A creation card (agent-start / agent-handoff), not a delivered message. */
  agentStart: boolean;
  agentHandoff: boolean;
  /** On agent-start: the Dispatch that started the worker. */
  dispatchId?: string;
  /** Whether the message carries images (Orca opens the card for them too; they are not drawn here). */
  hasImages: boolean;
  timestamp: number | null;
  /** A message Orca wrote itself (an automation's run, a connector's delivery): its mark, heading and words
   *  (host-message-kind.ts), drawn on this card in place of an agent's. */
  host?: HostCard;
}>;

function readBodyBlocks(value: unknown): BodyBlock[] {
  if (!Array.isArray(value)) return [];
  return value.filter(isRecord).map((block) => ({
    type: typeof block.type === 'string' ? block.type : 'unknown',
    ...(typeof block.text === 'string' ? { text: block.text } : {}),
  }));
}

/** The card an item draws as: a creation fact, or a message another agent sent. Null when it is neither. */
export function agentMessageOfItem(
  item: ItemView,
  crew?: LiveCrewSnapshot,
  { includeOrchestrationPayload = true }: { includeOrchestrationPayload?: boolean } = {},
): OrcaAgentMessage | null {
  const body = item.orca?.body;
  if (!isRecord(body)) return null;
  const timestamp = item.observedAt ?? item.orca?.observedAt ?? null;
  if (body.kind === 'agent-start' || body.kind === 'agent-handoff') {
    const handoff = body.kind === 'agent-handoff';
    const from = readAgentMessageSource({ kind: 'agent', senders: [handoff ? body.agent : body.worker], orchestration: null });
    if (!from) return null;
    const blocks: BodyBlock[] = [{ type: 'text', text: typeof body.task === 'string' ? body.task : '' }];
    const heading = agentMessageHeading(from, { agentStart: true, agentHandoff: handoff, blocks });
    return {
      id: item.itemId,
      from: sourceWithCrew(from, crew),
      heading,
      headingText: agentMessageHeadingText(heading),
      text: agentMessageTranscriptText(blocks, from),
      agentStart: true,
      agentHandoff: handoff,
      ...(!handoff && typeof body.dispatchId === 'string' ? { dispatchId: body.dispatchId } : {}),
      hasImages: false,
      timestamp,
    };
  }
  const host = hostDrawingOf(item);
  if (host?.drawing === 'card' && body.kind === 'message') {
    const blocks = readBodyBlocks(body.blocks);
    return {
      id: item.itemId,
      from: { kind: 'agent', senders: [], orchestration: null },
      heading: 'generic',
      headingText: host.card.heading,
      text: host.card.text,
      agentStart: false,
      agentHandoff: false,
      hasImages: blocks.some((block) => block.type === 'image-ref'),
      timestamp,
      host: host.card,
    };
  }
  if (body.kind !== 'message' || body.role !== 'user' || body.from === undefined) return null;
  const from = readAgentMessageSource(body.from);
  if (!from) return null;
  const blocks = readBodyBlocks(body.blocks);
  const heading = agentMessageHeading(from, { blocks });
  return {
    id: item.itemId,
    from: sourceWithCrew(from, crew),
    heading,
    headingText: agentMessageHeadingText(heading, from),
    text: !includeOrchestrationPayload && from.orchestration
      ? agentMessageDisplayText(blocks, from, false, false) ?? ''
      : agentMessageTranscriptText(blocks, from),
    agentStart: false,
    agentHandoff: false,
    hasImages: blocks.some((block) => block.type === 'image-ref'),
    timestamp,
  };
}

/** Resolve by Orca's party identifiers. The journal still owns the sender and its relationship when the item arrived. */
function sourceWithCrew(source: AgentMessageSource, crew?: LiveCrewSnapshot): AgentMessageSource {
  if (crew?.status !== 'ok') return source;
  const rows = [...crew.sections.managedBy, ...crew.sections.managing, ...crew.sections.talkingWith];
  const senders = source.senders.map((sender) => {
    const { party } = sender;
    const row = rows.find((candidate) =>
      candidate.sendAddress === party.address ||
      (candidate.openTarget?.kind === 'chat' && candidate.openTarget.sessionId === party.orcaSessionId) ||
      (candidate.openTarget?.kind === 'terminal' && candidate.openTarget.handle === party.terminalHandle));
    if (!row) return sender;
    const status = row.pendingQuestion ? 'Needs an answer'
      : row.status === 'done' && row.task?.state === 'failed' ? 'Failed' : crewStatusLabel(row.status);
    return { ...sender, name: agentMessageSenderName(row.label) ?? sender.name, agent: row.agentKind || sender.agent, liveStatus: status };
  });
  return { ...source, senders };
}
