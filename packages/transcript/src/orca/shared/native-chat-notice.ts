// Ported from stablyai/orca @ ccd4592:
//   src/shared/native-chat/native-chat-notice.ts (the block a system row draws as its notice, and the look it takes)
//   src/shared/agent-session/view/structured-agent-session-status-block.ts (a status item as that block)
//   src/shared/agent-session/view/agent-session-host-status-rows.ts (AGENT_SESSION_HOST_STATUS_COPY)
//   src/shared/agent-session/agent-session-fork.ts, journal/agent-session-turn-notice.ts,
//     lifecycle/agent-session-orca-stop.ts, src/shared/native-chat/native-chat-stopped-before-start.ts
//     (the AGENT_SESSION_*_PRESENTATION keys)
//   src/shared/native-chat/native-chat-types.ts (NATIVE_CHAT_INTERRUPTED_STATUS_TEXT)
//   src/shared/native-chat/claude-model-fallback.ts (the "Claude switched models" line)
//   src/shared/agent-session/failures/agent-session-usage-limit.ts, agent-session-usage-limit-words.ts,
//     agent-session-failure-copy.ts, agent-session-failure-quoted-detail.ts, src/shared/sentence-joining.ts
//     (the usage-limit sentence and a failure's Details)
//   src/shared/native-chat/input/native-chat-background-task-row.ts,
//     src/shared/native-chat/transcript/native-chat-background-task-run.ts, src/shared/background-task-roster.ts,
//     src/shared/background-task-copy.ts, src/shared/agent-status/presentation/agent-child-row-name.ts
//     (a system row's background-task blocks as Orca's task rows, their plain-text twins dropped)
//   src/shared/native-chat/transcript/native-chat-prose.ts (nativeChatProseToMarkdown)
//   src/renderer/src/components/native-chat/messages/notices/NativeChatNoticeRow.tsx (which words each look says)
// From Orca v1.4.301 (same license):
//   src/shared/native-chat/transcript/events/sent-session-request.ts, src/shared/bots/bot-request-card-view.ts
//     (a status with presentation `sent-session-request`: "Handed to <chat> · <subject>", or "Asked …" for a question)
// From Orca v1.4.309 (same license):
//   src/shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch.ts (the harness-switched row),
//   src/renderer/src/components/native-chat/messages/notices/NativeChatHarnessSwitchedRow.tsx (its words, Orca's own
//     code through @elmo/orca-chat: "Switched from <agent> to <agent>", drawn as Fire's divider),
//   src/shared/native-chat/transcript/notices/native-chat-notice.ts :144-147 and :182-188 (where the automatic-switch
//     and account-switch looks fall), their readers and words Orca's own code through @elmo/orca-chat
//     (automatic-switch-note.ts, agent-account-switch-notice.ts, NativeChatSwitchingAccountsLine.tsx,
//     native-chat-switch-notice-text.ts): "Moved to <account>" as Fire's divider, the saved-account note as an aside
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes:
//   - A sent session request is the 'request' look (Orca's NativeChatSentSessionRequest event row), read from the
//     block's `sentSessionRequest`; without a valid one the status is its plain line, as in Orca.
//   - Reads Orca's journal body from ItemView.orca.body (status items and system messages) instead of a
//     projected NativeChatMessage; zod schemas are plain type guards. An item from a server without `orca`
//     falls back to its ItemView text, read as an aside.
//   - One flat OrcaNotice (look, tone, text, detail) for the row to draw, instead of Orca's look union plus
//     the block: the row's words are decided here, in English (no i18n).
//   - Usage limit: the sentence only ("Claude hit its weekly limit. It resets at 3:00 PM."); the Continue Now
//     button, the usage actions and auto-continue are dropped.
//   - Orca stop: no host context here, so the original words stay (Orca's own fallback). Sign-in buttons,
//     Antigravity sign-in words, WSL distro words and the goal-control rewording (a translation) are dropped.
//   - A settled permission (Codex safety review, Claude denied) is a 'details' disclosure; a pull-request
//     event reads as an ordinary line; model ids in the fallback line are shown as the provider sent them.
//   - A system row with a background-task block reads as 'background-task' with Orca's run rows; the row's
//     other prose (its twins removed) is kept as text.
//   - A row Orca wrote itself (host-message-kind.ts) is asked first: a bot's later kickoff and a took-over turn are
//     dividers, and the cards a bot's actions leave (an automation saved, a wait, a run that couldn't start, a tool
//     added, an item note) are the 'request' look as one event row, its mark (`icon`) and lines from Orca's words.

import {
  accountSwitchNoticeText,
  automaticSwitchLabel,
  harnessSwitchedLabel,
  readAgentAccountSwitchFrame,
  readAutomaticSwitchMove,
} from '@elmo/orca-chat/generated/chat.js';
import type { LiveChildWork } from '@elmo/orca-client/orca-live';
import type { ItemView } from '@elmo/orca-client/companion-api';
import { turnVerdict } from './native-chat-turn-status';
import { formatContextTokenCount } from './native-chat-context-usage-summary';
import { hostDrawingOf } from './host-message-kind';
import { WORK_WORD, workStatus, type WorkState } from './work-of-others';

// ─── Presentation keys and copy ─────────────────────────────────────────────

export const AGENT_SESSION_FORKED_FROM_PRESENTATION = 'forked-from';
/** Orca 1.4.309 agent-session-provider-switch.ts AGENT_SESSION_HARNESS_SWITCHED_PRESENTATION. */
export const AGENT_SESSION_HARNESS_SWITCHED_PRESENTATION = 'harness-switched';
export const AGENT_SESSION_TURN_NOTICE_PRESENTATION = 'turn-notice';
export const AGENT_SESSION_ORCA_STOP_PRESENTATION = 'orca-stop';
export const NATIVE_CHAT_STOPPED_BEFORE_START_PRESENTATION = 'stopped-before-start';
export const NATIVE_CHAT_INTERRUPTED_STATUS_TEXT = 'Conversation interrupted';

export const NATIVE_CHAT_NOTICE_COPY = {
  compaction: 'Context compacted',
  idleCompaction: 'Context compacted while idle',
  contextCleared: 'Context cleared',
  forkedFrom: 'Forked from',
  plan: 'Plan',
  details: 'Details',
  /** BOT_REQUEST_CARD_COPY: a sent session request's heading, by its purpose. */
  asked: 'Asked',
  handedTo: 'Handed to',
  /** Its approval records' (youDenied) and, for a plan, the answer's. */
  denied: 'You denied',
  answered: 'You answered',
  /** Its receipt (url-finished) once the user is through with a page they opened. */
  pageFinished: 'Sign-in finished',
} as const;

/** Orca's SENT_SESSION_REQUEST_PRESENTATION: a message this chat sent another chat (a question or a handoff). */
export const SENT_SESSION_REQUEST_PRESENTATION = 'sent-session-request';

export const AGENT_SESSION_HOST_STATUS_COPY = {
  /** A repair skipped rows it could not read. */
  'history-repaired': "Part of this chat's history couldn't be loaded.",
  /** In place of an item too large for any history page. */
  'history-item-too-large': 'This part of the chat was too large to show.',
  /** Before turns the agent's own history has that were made outside this chat. */
  'continued-outside': 'Continued outside this chat.',
  /** The same, when replies above were dropped from the agent's history elsewhere. */
  'continued-outside-rewound':
    "Continued outside this chat. Earlier replies above are no longer in this conversation's history.",
} as const;

export type AgentSessionHostStatusPresentation = keyof typeof AGENT_SESSION_HOST_STATUS_COPY;

export function isAgentSessionHostStatusPresentation(
  presentation: string | undefined,
): presentation is AgentSessionHostStatusPresentation {
  return presentation !== undefined && Object.hasOwn(AGENT_SESSION_HOST_STATUS_COPY, presentation);
}

// ─── The notice ─────────────────────────────────────────────────────────────

export type OrcaNoticeTone = 'warning' | 'error' | 'notice';

export type OrcaNoticeLook =
  /** A rule across the chat with its label: compaction, context cleared, forked from. */
  | 'divider'
  /** A boxed line with its icon when it has a tone; plain text when it has none. */
  | 'line'
  /** Faint plain text: a system row with no notice of its own ("Conversation interrupted"), host status. */
  | 'aside'
  /** Laid out in columns, so drawn in monospace. */
  | 'command-output'
  /** The agent's plan, as a card. */
  | 'plan'
  /** A collapsed disclosure: `text` is its summary, `detail` its body. */
  | 'details'
  /** Orca's background-task rows (`tasks`), after any prose of the row's own (`text`). */
  | 'background-task'
  /** A message this chat sent another chat (`request`): Orca's event row, "Handed to <chat> · <subject>". */
  | 'request'
  /** An answer to a request for approval that carried the user's own words (`request`, and `said` under it). */
  | 'answer'
  /** Where the history was summarized: a centered label between two short fading rules, with any sizes (`sizes`). */
  | 'compaction'
  /** A bot's memory changed (`memory`): a faint line that opens to its receipt. */
  | 'memory'
  /** A tidy-up changed the bot's memory: one faint line, "Tidied memory · 2 changes". */
  | 'tidy';

export type OrcaBackgroundTaskKind = 'agent' | 'workflow' | 'command' | 'monitor' | 'unknown';
export type OrcaBackgroundTaskState =
  | 'working'
  | 'monitoring'
  | 'waiting'
  | 'blocked'
  | 'done'
  | 'idle'
  | 'unverifiable';

/** One task row's words, as Orca's transcript draws it. */
export type OrcaBackgroundTaskRun = Readonly<{
  taskId: string;
  kind: OrcaBackgroundTaskKind;
  state: OrcaBackgroundTaskState;
  label: string;
  /** The state and the time: "done · 3m 12s". */
  status: string;
  /** "18.2k tokens", on hover. */
  tokens: string | null;
  /** The provider's own outcome sentence, when it sent one. */
  sentence: string | null;
  /** "Output: /tmp/…", when the provider named the file. */
  output: string | null;
}>;

export type OrcaNotice = Readonly<{
  look: OrcaNoticeLook;
  tone: OrcaNoticeTone | null;
  /** The words: the divider's label, the line's sentence, the disclosure's summary. '' on a task row with no prose. */
  text: string;
  /** Behind "Details": provider words, a log tail, or the provider frame Orca kept. */
  detail?: string;
  /** A provider message in Details, rendered as prose with web links. */
  detailFormat?: 'message';
  /** On a fork's divider: the chat it came from. */
  forkedFrom?: Readonly<{ sessionId: string; sourceName: string }>;
  /** On 'background-task': one row per task block. */
  tasks?: readonly OrcaBackgroundTaskRun[];
  /** On 'request': Orca's event row. Its heading ("Handed to", "Asked", "Created automation"), what it names (the
   *  chat it went to, the automation), what follows ('' for none), and its mark (a sent request when absent). */
  request?: OrcaEventLine;
  /** On 'request': the event's further lines, each drawn the same way (an item note that changed several items). */
  moreRequests?: readonly OrcaEventLine[];
  /** On 'answer': the user's words, as they went to the agent. */
  said?: string;
  /** On 'compaction': the context sizes the provider reported, "152k → 9.8k tokens". */
  sizes?: string;
  /** On 'memory': what changed, each value already hidden where it looks secret. */
  memory?: BotMemoryUpdatedNote;
}>;

/** Orca's BotMemoryUpdatedNote (shared/bots/bot-memory-updated-note.ts). */
export type BotMemoryUpdatedNote = Readonly<{
  botId: string;
  added: readonly string[];
  removed: readonly string[];
  topics: readonly string[];
  otherChanges: number;
}>;

/** The mark an event row wears: a sent request, or one of the cards Orca writes when a bot acts through it. */
export type OrcaEventIcon = 'refused' | 'sent' | 'automation' | 'wait' | 'failed' | 'tool' | 'item' | 'done' | 'pull-request';

export type OrcaEventLine = Readonly<{ heading: string; recipient: string; subject: string; icon?: OrcaEventIcon;
  /** What the recipient opens: a page. */
  url?: string }>;

/** The pull requests a tool call opened (engine opened_pull_requests.py). */
export function pullRequestsOf(item: ItemView): readonly Readonly<{ name: string; url: string }>[] {
  const made = item.orca?.body.pullRequests;
  return Array.isArray(made) ? made.filter((one) => typeof one?.name === 'string' && /^https?:\/\//.test(one?.url)) : [];
}

/** Orca's "Opened orca#3", a line for each; null when these opened none. */
export function pullRequestsNotice(items: readonly ItemView[]): OrcaNotice | null {
  const made = [...new Map(items.flatMap((item) => pullRequestsOf(item)).map((one) => [one.url, one])).values()];
  const [request, ...moreRequests] = made.map(({ name, url }): OrcaEventLine => ({ heading: 'Opened', recipient: name, subject: '', icon: 'pull-request', url }));
  return request ? { look: 'request', tone: null, text: '', request, moreRequests } : null;
}

export type OrcaNoticeContext = Readonly<{
  /** The chat's agent, for sentences that name it ("Claude hit its usage limit."). */
  agentName?: string;
  /** The reader's clock and locale, for a usage limit's reset time. */
  now?: number;
  locale?: string;
  childWork?: LiveChildWork;
}>;

// ─── Blocks, read from Orca's journal body ──────────────────────────────────

type ProviderFrame = Readonly<{
  provider: string;
  kind: string;
  payload: Readonly<{ head: string; byteLength: number; truncated: boolean }>;
}>;

type ProviderRetry = Readonly<{ attempt?: number; maxRetries?: number; status?: number; cause?: string }>;

type FailureFact = Readonly<{
  kind: string;
  detail?: Readonly<{ text: string; audience: 'person' | 'log' }>;
  usageLimit?: unknown;
  retry?: ProviderRetry;
  /** The app's name, on a retry one of Fire's own connections reports. */
  app?: string;
}>;

type TextBlock = Readonly<{
  type: 'text';
  text: string;
  presentation?: string;
  tone?: string;
  providerFrame?: ProviderFrame;
  failure?: FailureFact;
  orcaStop?: Readonly<{ cause: string }>;
  forkedFrom?: Readonly<{ sessionId: string }>;
  sentSessionRequest?: SentSessionRequest;
  compaction?: Readonly<{ tokensBefore?: number; tokensAfter?: number; idle?: true }>;
  botMemoryUpdated?: BotMemoryUpdatedNote;
  tidyUp?: Readonly<{ botId: string; changes: number }>;
  harnessSwitch?: Readonly<{ fromAgent: string; toAgent: string; toModel?: string }>;
}>;

// ─── Bot memory and tidy-up notes (Orca v1.4.301) ───────────────────────────

const BOT_MEMORY_UPDATED_NOTE = 'Memory updated';

const isStringArray = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((entry) => typeof entry === 'string');

/** Orca's BotMemoryUpdatedNoteSchema, as a type guard. */
function readBotMemoryUpdated(value: unknown): BotMemoryUpdatedNote | undefined {
  if (!isRecord(value) || typeof value.botId !== 'string') return undefined;
  const { added, removed, topics, otherChanges } = value;
  if (!isStringArray(added) || !isStringArray(removed) || !isStringArray(topics)) return undefined;
  if (typeof otherChanges !== 'number' || !Number.isInteger(otherChanges) || otherChanges < 0) return undefined;
  return { botId: value.botId, added, removed, topics, otherChanges };
}

/** Orca's readTidyUpNote. */
function readTidyUp(value: unknown): { botId: string; changes: number } | undefined {
  return isRecord(value) && typeof value.botId === 'string' && typeof value.changes === 'number'
    ? { botId: value.botId, changes: value.changes }
    : undefined;
}

/** Orca's agentSessionCompactionRow sizes: whole token counts of at least one. */
function readCompaction(value: unknown): TextBlock['compaction'] {
  if (!isRecord(value)) return undefined;
  const count = (n: unknown) => (typeof n === 'number' && Number.isFinite(n) && n >= 1 ? Math.round(n) : undefined);
  const tokensBefore = count(value.tokensBefore);
  const tokensAfter = count(value.tokensAfter);
  const out = {
    ...(tokensBefore !== undefined ? { tokensBefore } : {}),
    ...(tokensAfter !== undefined ? { tokensAfter } : {}),
    ...(value.idle === true ? { idle: true as const } : {}),
  };
  return Object.keys(out).length ? out : undefined;
}

/** Orca's botMemoryUpdatedSummary: "Memory updated · 1 note changed", or a change count past two kinds. */
export function botMemoryUpdatedSummary(note: BotMemoryUpdatedNote): string {
  const counts = [
    [note.added.length, 'added'],
    [note.removed.length, 'removed'],
    [note.topics.length, note.topics.length === 1 ? 'note changed' : 'notes changed'],
  ] as const;
  const parts = counts.filter(([count]) => count > 0);
  const count = counts.reduce((total, [n]) => total + n, note.otherChanges);
  const summary =
    note.otherChanges > 0 || parts.length > 2
      ? `${count} ${count === 1 ? 'change' : 'changes'}`
      : parts.map(([n, word]) => `${n} ${word}`).join(', ');
  return summary ? `${BOT_MEMORY_UPDATED_NOTE} · ${summary}` : BOT_MEMORY_UPDATED_NOTE;
}

export const BOT_MEMORY_UPDATED_COPY = {
  added: 'Added',
  removed: 'Removed',
  noteChanged: 'Note changed',
  indexChanged: 'MEMORY.md changed',
} as const;

export type BotMemoryUpdatedRow = { change: 'added' | 'removed' | 'noteChanged'; key: string; text: string };

/** Orca's botMemoryUpdatedRows: the receipt under a memory note, one row per change. */
export function botMemoryUpdatedRows(note: BotMemoryUpdatedNote): BotMemoryUpdatedRow[] {
  const seen = new Map<string, number>();
  const rows = (change: BotMemoryUpdatedRow['change'], lines: readonly string[]) =>
    lines.map((text) => {
      const occurrence = (seen.get(`${change}:${text}`) ?? 0) + 1;
      seen.set(`${change}:${text}`, occurrence);
      return { change, key: `${text}:${occurrence}`, text };
    });
  return [...rows('added', note.added), ...rows('removed', note.removed), ...rows('noteChanged', note.topics)];
}

/** Orca's tidy-up line: "Tidied memory · 1 change". */
export function tidiedMemoryText(changes: number): string {
  return `Tidied memory · ${changes} ${changes === 1 ? 'change' : 'changes'}`;
}

/** Orca's SentSessionRequestSchema. */
type SentSessionRequest = Readonly<{ purpose: 'question' | 'handoff'; recipient: string; subject: string }>;

function readSentSessionRequest(value: unknown): SentSessionRequest | undefined {
  if (!isRecord(value) || (value.purpose !== 'question' && value.purpose !== 'handoff')) return undefined;
  const { recipient, subject } = value;
  if (typeof recipient !== 'string' || recipient.length < 1 || recipient.length > 200) return undefined;
  if (typeof subject !== 'string' || subject.length > 300) return undefined;
  return { purpose: value.purpose, recipient, subject };
}

type BackgroundTaskBlock = Readonly<{
  type: 'background-task';
  taskId: string;
  kind: string;
  label: string;
  state: string;
  summary?: string;
  error?: string;
  outputFile?: string;
  tokens?: number;
  startedAt?: number;
  settledAt?: number;
}>;

type Block = TextBlock | BackgroundTaskBlock | Readonly<{ type: 'other' }>;

type Rec = Record<string, unknown>;

const isRecord = (value: unknown): value is Rec =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const optString = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined);
const optNumber = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined;

function readProviderFrame(value: unknown): ProviderFrame | undefined {
  if (!isRecord(value) || typeof value.provider !== 'string' || typeof value.kind !== 'string') return undefined;
  const payload = isRecord(value.payload) ? value.payload : {};
  return {
    provider: value.provider,
    kind: value.kind,
    payload: {
      head: optString(payload.head) ?? '',
      byteLength: optNumber(payload.byteLength) ?? 0,
      truncated: payload.truncated === true,
    },
  };
}

function readFailure(value: unknown): FailureFact | undefined {
  if (!isRecord(value) || typeof value.kind !== 'string') return undefined;
  const raw = isRecord(value.detail) ? value.detail : null;
  const audience: 'person' | 'log' | null =
    raw?.audience === 'person' ? 'person' : raw?.audience === 'log' ? 'log' : null;
  const detail = raw && typeof raw.text === 'string' && audience ? { text: raw.text, audience } : undefined;
  const retry = isRecord(value.retry) ? {
    attempt: optNumber(value.retry.attempt),
    maxRetries: optNumber(value.retry.maxRetries),
    status: optNumber(value.retry.status),
    cause: optString(value.retry.cause),
  } : undefined;
  return { kind: value.kind, detail, usageLimit: value.usageLimit, retry, app: optString(value.app) };
}

function readTextBlock(value: Rec): TextBlock {
  const providerFrame = readProviderFrame(value.providerFrame);
  const failure = readFailure(value.failure);
  const sentSessionRequest = readSentSessionRequest(value.sentSessionRequest);
  const compaction = readCompaction(value.compaction);
  const botMemoryUpdated = readBotMemoryUpdated(value.botMemoryUpdated);
  const tidyUp = readTidyUp(value.tidyUp);
  return {
    type: 'text',
    text: typeof value.text === 'string' ? value.text : '',
    ...(typeof value.presentation === 'string' ? { presentation: value.presentation } : {}),
    ...(typeof value.tone === 'string' ? { tone: value.tone } : {}),
    ...(providerFrame ? { providerFrame } : {}),
    ...(failure ? { failure } : {}),
    ...(isRecord(value.orcaStop) && typeof value.orcaStop.cause === 'string' ? { orcaStop: { cause: value.orcaStop.cause } } : {}),
    ...(isRecord(value.forkedFrom) && typeof value.forkedFrom.sessionId === 'string'
      ? { forkedFrom: { sessionId: value.forkedFrom.sessionId } }
      : {}),
    ...(sentSessionRequest ? { sentSessionRequest } : {}),
    ...(compaction ? { compaction } : {}),
    ...(botMemoryUpdated ? { botMemoryUpdated } : {}),
    ...(tidyUp ? { tidyUp } : {}),
    ...(isRecord(value.harnessSwitch) && typeof value.harnessSwitch.fromAgent === 'string'
      && typeof value.harnessSwitch.toAgent === 'string'
      ? { harnessSwitch: {
          fromAgent: value.harnessSwitch.fromAgent,
          toAgent: value.harnessSwitch.toAgent,
          ...(typeof value.harnessSwitch.toModel === 'string' ? { toModel: value.harnessSwitch.toModel } : {}),
        } }
      : {}),
  };
}

function readBackgroundTaskBlock(value: Rec): BackgroundTaskBlock | null {
  if (typeof value.taskId !== 'string') return null;
  const summary = optString(value.summary);
  const error = optString(value.error);
  const outputFile = optString(value.outputFile);
  const tokens = optNumber(value.tokens);
  const startedAt = optNumber(value.startedAt);
  const settledAt = optNumber(value.settledAt);
  return {
    type: 'background-task',
    taskId: value.taskId,
    kind: optString(value.kind) ?? 'unknown',
    label: optString(value.label) ?? '',
    state: optString(value.state) ?? 'unverifiable',
    ...(summary !== undefined ? { summary } : {}),
    ...(error !== undefined ? { error } : {}),
    ...(outputFile !== undefined ? { outputFile } : {}),
    ...(tokens !== undefined ? { tokens } : {}),
    ...(startedAt !== undefined ? { startedAt } : {}),
    ...(settledAt !== undefined ? { settledAt } : {}),
  };
}

function readBlocks(value: unknown): Block[] {
  if (!Array.isArray(value)) return [];
  return value.map((block): Block => {
    if (!isRecord(block)) return { type: 'other' };
    if (block.type === 'text') return readTextBlock(block);
    if (block.type === 'background-task') return readBackgroundTaskBlock(block) ?? { type: 'other' };
    return { type: 'other' };
  });
}

const isTextBlock = (block: Block): block is TextBlock => block.type === 'text';
const isBackgroundTaskBlock = (block: Block): block is BackgroundTaskBlock => block.type === 'background-task';

/** A status item as its one notice block (structuredAgentSessionStatusBlock); a turn record is none. */
function statusBlock(body: Rec): TextBlock | null {
  if (body.turnLifecycle !== undefined) return null;
  const block = readTextBlock(body);
  if (block.presentation !== undefined || block.tone !== undefined || block.failure || block.orcaStop) return block;
  // A Claude model fallback with no notice of its own is read as one (a turn notice, notice tone).
  const fallback = readClaudeModelFallbackFrame(block.providerFrame);
  return fallback
    ? { ...block, text: claudeModelFallbackText(fallback), presentation: AGENT_SESSION_TURN_NOTICE_PRESENTATION, tone: 'notice' }
    : block;
}

export function nativeChatProseToMarkdown(blocks: readonly Block[]): string {
  return blocks
    .filter(isTextBlock)
    .map((block) => block.text)
    .filter((text) => text.length > 0)
    .join('\n\n');
}

/** The block a system row draws as its notice. A system row without one reads as a faint aside. */
function nativeChatNoticeBlock(blocks: readonly Block[]): TextBlock | undefined {
  return blocks.find(
    (block): block is TextBlock => isTextBlock(block) &&
      (block.presentation !== undefined || block.tone !== undefined || !!block.failure || block.providerFrame?.kind === 'notification:error'),
  );
}

// ─── Claude model fallback ──────────────────────────────────────────────────

const CLAUDE_MODEL_FALLBACK_FRAME_KIND = 'message:assistant:content:fallback';
const CLAUDE_MODEL_FALLBACK_COPY = 'Claude switched models: {{from}} → {{to}}.';
const MAX_MODEL_ID_CHARS = 200;

type ClaudeModelFallback = { from: string; to: string };

function modelOf(value: unknown): string | null {
  const model = isRecord(value) && typeof value.model === 'string' ? value.model.trim() : '';
  return model && model.length <= MAX_MODEL_ID_CHARS ? model : null;
}

function readClaudeModelFallbackFrame(frame: ProviderFrame | undefined): ClaudeModelFallback | null {
  if (frame?.provider !== 'claude' || frame.kind !== CLAUDE_MODEL_FALLBACK_FRAME_KIND || frame.payload.truncated) {
    return null;
  }
  try {
    const value: unknown = JSON.parse(frame.payload.head);
    if (!isRecord(value) || value.type !== 'fallback') return null;
    const from = modelOf(value.from);
    const to = modelOf(value.to);
    return from && to ? { from, to } : null;
  } catch {
    return null;
  }
}

function claudeModelFallbackText({ from, to }: ClaudeModelFallback): string {
  return CLAUDE_MODEL_FALLBACK_COPY.replace('{{from}}', () => from).replace('{{to}}', () => to);
}

// ─── Usage limit and failure details ────────────────────────────────────────

const USAGE_LIMIT_COPY = {
  theAgent: 'The agent',
  usageLimitReached: '{{agent}} hit its usage limit.',
  usageLimitReachedNamed: '{{agent}} hit its {{window}} limit.',
  usageLimitResetsAt: 'It resets at {{when}}.',
} as const;

const USAGE_LIMIT_WINDOW_COPY = {
  session: 'session',
  weekly: 'weekly',
  weeklyModel: 'weekly model',
  credits: 'extra usage',
} as const;

type UsageLimitWindow = keyof typeof USAGE_LIMIT_WINDOW_COPY;
type UsageLimit = { window?: UsageLimitWindow; resetsAt?: number };

/** A limit as a reader meets it; undefined when it names nothing this build knows. */
function readUsageLimit(value: unknown): UsageLimit | undefined {
  if (!isRecord(value)) return undefined;
  const window = (Object.keys(USAGE_LIMIT_WINDOW_COPY) as UsageLimitWindow[]).find((known) => known === value.window);
  const resetsAt = optNumber(value.resetsAt);
  const validReset = resetsAt !== undefined && resetsAt > 0 ? resetsAt : undefined;
  return window || validReset ? { ...(window ? { window } : {}), ...(validReset ? { resetsAt: validReset } : {}) } : undefined;
}

/** A reset time in the reader's own clock: the time alone today, else with its day. */
export function formatUsageLimitResetClock(resetsAt: number, now: number = Date.now(), locale?: string): string {
  const at = new Date(resetsAt);
  const today = at.toDateString() === new Date(now).toDateString();
  return new Intl.DateTimeFormat(
    locale,
    today
      ? { hour: 'numeric', minute: '2-digit' }
      : { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' },
  ).format(at);
}

// Japanese and Chinese run on after a full-width terminator; any other sentence takes a space.
const RUNS_ON_AFTER = /[。！？]$/;

function joinSentences(sentences: readonly string[]): string {
  return sentences
    .map((sentence, index) => (index === 0 || RUNS_ON_AFTER.test(sentences[index - 1]!) ? sentence : ` ${sentence}`))
    .join('');
}

/** "Claude hit its weekly limit. It resets at 3:00 PM." */
export function usageLimitSentence(usageLimit: unknown, context: OrcaNoticeContext = {}): string {
  const limit = readUsageLimit(usageLimit);
  const agent = context.agentName ?? USAGE_LIMIT_COPY.theAgent;
  const lead = limit?.window
    ? USAGE_LIMIT_COPY.usageLimitReachedNamed
        .replace('{{agent}}', () => agent)
        .replace('{{window}}', () => USAGE_LIMIT_WINDOW_COPY[limit.window!])
    : USAGE_LIMIT_COPY.usageLimitReached.replace('{{agent}}', () => agent);
  const reset =
    limit?.resetsAt !== undefined ? formatUsageLimitResetClock(limit.resetsAt, context.now, context.locale) : null;
  return joinSentences([lead, ...(reset ? [USAGE_LIMIT_COPY.usageLimitResetsAt.replace('{{when}}', () => reset)] : [])]);
}

/** The detail behind a failure's Details, when the host provided one. */
function failureDetailText(fact: FailureFact | undefined): string | undefined {
  const detail = fact?.detail;
  return detail && fact.kind !== 'pluginInputRequired' && !(detail.audience === 'log' && fact.kind === 'providerRetrying')
    ? detail.text
    : undefined;
}

/** What Orca's Details disclosure holds: the failure's detail, then the provider frame. */
function detailsBody(block: TextBlock, detail: string | undefined): string | undefined {
  const frame = block.providerFrame;
  if (!detail && !frame) return undefined;
  return `${detail ?? ''}${detail && frame ? '\n\n' : ''}${frame?.payload.head ?? ''}${frame?.payload.truncated ? '\n…' : ''}`;
}

/** The provider may append an error envelope to a line, including an incomplete one. */
function failurePayloadStart(text: string): number {
  return text.search(/\{\s*(?:"|}|$)|\[\s*(?:[\[{"\]]|\d|-\d|true\b|false\b|null\b|$)/);
}

function withoutFailureMetadata(text: string): string | undefined {
  const clean = text
    .replace(/^unexpected status \d{3}[^:]*:\s*/i, '')
    .replace(/(?:,\s*|\s+|^)url\s*:\s*(?:https?|wss?):\/\/[^\s,]+/gi, '')
    .replace(/(?:,\s*|\s+|^)(?:(?:thread|turn|request)[\s_-]*id|cf-ray)\s*[:=]\s*(?:"[^"]*"|[^\s,;]+)/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
  return clean || undefined;
}

function failureMessageFromPayload(text: string): string | undefined {
  try {
    const value: unknown = JSON.parse(text);
    if (!isRecord(value)) return undefined;
    const message = isRecord(value.error) ? value.error.message : value.message;
    if (typeof message !== 'string') return undefined;
    const payloadStart = failurePayloadStart(message);
    return withoutFailureMetadata(payloadStart < 0 ? message : message.slice(0, payloadStart));
  } catch {
    return undefined;
  }
}

function failureText(text: string): string | undefined {
  const payloadStart = failurePayloadStart(text);
  if (payloadStart < 0) return withoutFailureMetadata(text);
  return withoutFailureMetadata(text.slice(0, payloadStart)) ?? failureMessageFromPayload(text.slice(payloadStart));
}

/** Read the error's words from the journal instead of attaching the provider envelope. */
function failureNotice(block: TextBlock, context: OrcaNoticeContext): OrcaNotice {
  const usageLimit = block.failure?.kind === 'usageLimitReached';
  const frameMessage = failureMessageFromPayload(block.providerFrame?.payload.head ?? '');
  const rawDetail = failureDetailText(block.failure);
  const factDetail = rawDetail ? failureText(rawDetail) : undefined;
  const text = usageLimit ? usageLimitSentence(block.failure?.usageLimit, context)
    : failureText(block.text) ?? frameMessage ?? factDetail ?? 'Turn failed.';
  const detail = frameMessage === text ? factDetail : frameMessage ?? factDetail;
  return {
    look: 'line', tone: lineTone(block.tone), text,
    ...(detail && detail !== text && !text.endsWith(` ${detail}`) ? {
      detail,
      ...(detail === frameMessage || block.failure?.detail?.audience === 'person' ||
        (rawDetail !== undefined && failurePayloadStart(rawDetail) >= 0) ? { detailFormat: 'message' as const } : {}),
    } : {}),
  };
}

function retryNotice(block: TextBlock, context: OrcaNoticeContext): OrcaNotice {
  const retry = block.failure?.retry;
  const detail = block.failure?.detail?.text;
  // Older Codex journals carry the counter in the provider's words.
  const counter = /\breconnecting(?:\.{3}|…)?\s+(\d+)(?:\s*\/\s*(\d+))?/i;
  const match = counter.exec(detail ?? '') ?? counter.exec(block.text);
  const attempt = retry?.attempt ?? (match ? Number(match[1]) : undefined);
  const max = retry?.maxRetries ?? (match?.[2] ? Number(match[2]) : undefined);
  const provider = block.providerFrame?.provider;
  const agent = context.agentName ?? block.failure?.app ?? (provider === 'codex' ? 'Codex' : provider === 'claude' ? 'Claude' : 'The agent');
  const number = attempt ? ` (${attempt}${max ? `/${max}` : ''})` : '';
  // What Codex waits for, in its own words ("Reconnecting... waiting for network"), before the call that failed.
  const waits = /^reconnecting(?:\.{3}|…)?\s+(?!\d)(\S.*)/i.exec(detail ?? '')?.[1];
  const cause = (waits && waits[0]!.toUpperCase() + waits.slice(1)) ?? retry?.cause ?? (detail && !counter.test(detail) ? detail : block.text.split('\n')[1]);
  const reason = retry?.status === 401 ? 'The provider could not authenticate the request'
    : cause && failureText(cause)?.replace(/\b(?:https?|wss?):\/\/[^\s,]+/gi, '').trim();
  const text = `${agent} is retrying${number}.${reason ? ` ${reason.replace(/[.,:;]+$/, '').replace(/[^?!]$/, '$&.')}` : ''}`;
  return { look: 'line', tone: lineTone(block.tone) ?? 'warning', text };
}

// ─── Background tasks ───────────────────────────────────────────────────────

const KNOWN_TASK_STATES: readonly OrcaBackgroundTaskState[] = [
  'working', 'monitoring', 'waiting', 'blocked', 'done', 'idle', 'unverifiable',
];
const KNOWN_TASK_KINDS: readonly OrcaBackgroundTaskKind[] = ['agent', 'workflow', 'command', 'monitor', 'unknown'];
const IN_FLIGHT_TASK_STATES: ReadonlySet<string> = new Set(['working', 'monitoring', 'waiting']);

const BACKGROUND_TASK_COPY = {
  agent: 'Background agent',
  workflow: 'Background workflow',
  command: 'Background command',
  monitor: 'Background monitor',
  unknown: 'Background task',
  outputFile: 'Output: {{value0}}',
} as const;

const WORK_STATES: Record<OrcaBackgroundTaskState, WorkState> = {
  working: 'working',
  monitoring: 'working', // a monitor that watches is at work
  waiting: 'waiting',
  blocked: 'failed', // Orca's settled task that failed
  done: 'done',
  idle: 'stopped',
  unverifiable: 'unverifiable',
};
/** A background task's state among all the work of others (work-of-others.ts). */
export const backgroundWorkState = (state: OrcaBackgroundTaskState): WorkState => WORK_STATES[state];

const KIND_NOUNS: Record<OrcaBackgroundTaskKind, string> = {
  agent: 'background agent',
  workflow: 'background workflow',
  command: 'background command',
  monitor: 'background monitor',
  unknown: 'background task',
};

const SETTLED_VERBS: Record<string, string> = { done: 'finished', blocked: 'failed', idle: 'was stopped' };

/** Provider strings that carry no identity; the next label wins. */
const PLACEHOLDER_LABELS = new Set(['unknown', 'untitled', 'task', 'subagent']);

function usableLabel(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed && !PLACEHOLDER_LABELS.has(trimmed.toLowerCase()) ? trimmed : undefined;
}

/** Unknown states mean unverifiable; do not invent a task outcome. */
export function normalizeBackgroundTaskState(state: string): OrcaBackgroundTaskState {
  return KNOWN_TASK_STATES.find((known) => known === state) ?? 'unverifiable';
}

export function normalizeBackgroundTaskKind(kind: string): OrcaBackgroundTaskKind {
  return KNOWN_TASK_KINDS.find((known) => known === kind) ?? 'unknown';
}

function isSettledBackgroundTaskState(state: string): boolean {
  return !IN_FLIGHT_TASK_STATES.has(state);
}

/** The frozen plain-text twin a host writes beside a task block, for readers without task blocks. */
function backgroundTaskFallbackText(block: BackgroundTaskBlock): string {
  const sentence = block.summary?.trim() || block.error?.trim();
  if (sentence) return sentence;
  const noun = KIND_NOUNS[normalizeBackgroundTaskKind(block.kind)];
  const subject = block.label.trim() ? `${noun} "${block.label}"` : noun;
  if (!isSettledBackgroundTaskState(block.state)) return `Started ${subject}`;
  const verb = SETTLED_VERBS[block.state] ?? 'stopped reporting';
  return `${subject.charAt(0).toUpperCase()}${subject.slice(1)} ${verb}`;
}

/** The row's blocks without task blocks and without the twins their producer wrote; real adjacent prose stays. */
function withoutBackgroundTaskRows(blocks: readonly Block[]): Block[] {
  const wanted = new Map<string, number>();
  for (const block of blocks) {
    if (isBackgroundTaskBlock(block)) {
      const sentence = backgroundTaskFallbackText(block);
      wanted.set(sentence, (wanted.get(sentence) ?? 0) + 1);
    }
  }
  const twins = new Set<number>();
  blocks.forEach((block, index) => {
    const count = isTextBlock(block) ? (wanted.get(block.text) ?? 0) : 0;
    if (isTextBlock(block) && count > 0) {
      wanted.set(block.text, count - 1);
      twins.add(index);
    }
  });
  return blocks.filter((block, index) => !isBackgroundTaskBlock(block) && !twins.has(index));
}

function formatDuration(seconds: number): string {
  const total = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0;
  if (total < 60) return `${total}s`;
  const minutes = Math.floor(total / 60);
  if (minutes < 60) return `${minutes}m ${total % 60}s`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m ${total % 60}s`;
}

function tokenScaleText(value: number): string {
  return Number.isInteger(value) ? value.toFixed(0) : value.toFixed(1);
}

/** Locale-neutral compact token literals (18.2k). */
export function formatBackgroundTaskTokens(totalTokens: number): string {
  if (totalTokens < 1_000) return String(totalTokens);
  // Round before picking the unit, or 999_950 renders as "1000k" instead of "1m".
  const thousands = Math.round(totalTokens / 100) / 10;
  return thousands < 1_000 ? `${tokenScaleText(thousands)}k` : `${tokenScaleText(Math.round(totalTokens / 100_000) / 10)}m`;
}

/** One task row's words. Reads the task's durable state, never the turn's: background work outlives its turn. */
function backgroundTaskRun(block: BackgroundTaskBlock): OrcaBackgroundTaskRun {
  const kind = normalizeBackgroundTaskKind(block.kind);
  const state = normalizeBackgroundTaskState(block.state);
  // Fixed duration only after settlement; live time belongs to the ticking strip.
  const duration =
    isSettledBackgroundTaskState(state) && block.startedAt !== undefined && block.settledAt !== undefined
      ? formatDuration(Math.max(0, (block.settledAt - block.startedAt) / 1000))
      : null;
  return {
    taskId: block.taskId,
    kind,
    state,
    label: usableLabel(block.label) ?? BACKGROUND_TASK_COPY[kind],
    status: workStatus(WORK_WORD[WORK_STATES[state]], duration),
    tokens: block.tokens === undefined ? null : `${formatBackgroundTaskTokens(block.tokens)} tokens`,
    sentence: block.summary?.trim() || block.error?.trim() || null,
    output: block.outputFile ? BACKGROUND_TASK_COPY.outputFile.replace('{{value0}}', () => block.outputFile!) : null,
  };
}

/** A provider may publish running work only in its live roster. */
export function liveBackgroundTaskNotice(
  roster: LiveChildWork | undefined, alreadyDrawn: ReadonlySet<string>,
): OrcaNotice | null {
  const tasks = roster?.supportsTaskStop ? roster.tasks?.filter((task) => !alreadyDrawn.has(task.id)) : [];
  if (!tasks?.length) return null;
  return {
    look: 'background-task', tone: null, text: '',
    tasks: tasks.map((task) => backgroundTaskRun({
      type: 'background-task', taskId: task.id, kind: task.kind, state: task.state ?? 'working',
      label: task.description || task.name || '', tokens: task.totalTokens, startedAt: task.startedAt,
    })),
  };
}

// ─── Looks ──────────────────────────────────────────────────────────────────

/** Orca's nativeChatCompactionSizes and its words: "152k → 9.8k tokens", "from 152k tokens", "now 9.8k tokens". */
function compactionSizes(tokens: TextBlock['compaction']): string | undefined {
  const before = tokens?.tokensBefore ? formatContextTokenCount(tokens.tokensBefore) : undefined;
  const after = tokens?.tokensAfter ? formatContextTokenCount(tokens.tokensAfter) : undefined;
  if (before && after) return `${before} → ${after} tokens`;
  if (before) return `from ${before} tokens`;
  if (after) return `now ${after} tokens`;
  return undefined;
}

/** The host writes "Forked from <name>"; the name is what links to the source. */
function forkedFromSourceName(text: string): string {
  const lead = `${NATIVE_CHAT_NOTICE_COPY.forkedFrom} `;
  return text.startsWith(lead) ? text.slice(lead.length) : text;
}

const lineTone = (tone: string | undefined): OrcaNoticeTone | null =>
  tone === 'warning' || tone === 'error' || tone === 'notice' ? tone : null;

/** A notice block as the row Orca draws for it (nativeChatNoticeLook, then NativeChatNoticeRow's words). */
function noticeOfBlock(block: TextBlock, context: OrcaNoticeContext = {}, itemId?: string): OrcaNotice {
  const { presentation } = block;
  if (presentation === 'compaction') {
    const sizes = compactionSizes(block.compaction);
    return {
      look: 'compaction',
      tone: null,
      text: block.compaction?.idle ? NATIVE_CHAT_NOTICE_COPY.idleCompaction : NATIVE_CHAT_NOTICE_COPY.compaction,
      ...(sizes ? { sizes } : {}),
    };
  }
  // Orca's bot cards come before the plain line: a memory note opens to its receipt, a tidy-up is one faint line.
  if (block.botMemoryUpdated) {
    return { look: 'memory', tone: null, text: botMemoryUpdatedSummary(block.botMemoryUpdated), memory: block.botMemoryUpdated };
  }
  if (block.tidyUp) {
    return { look: 'tidy', tone: null, text: tidiedMemoryText(block.tidyUp.changes) };
  }
  if (presentation === 'context-cleared') {
    return { look: 'divider', tone: null, text: NATIVE_CHAT_NOTICE_COPY.contextCleared };
  }
  // Orca 1.4.309: where the chat moved to another agent (native-chat-notice.ts :136-142, NativeChatHarnessSwitchedRow).
  if (presentation === AGENT_SESSION_HARNESS_SWITCHED_PRESENTATION && block.harnessSwitch) {
    return { look: 'divider', tone: null, text: harnessSwitchedLabel(block.harnessSwitch.fromAgent, block.harnessSwitch.toAgent) };
  }
  if (presentation === AGENT_SESSION_FORKED_FROM_PRESENTATION && block.forkedFrom) {
    const sourceName = forkedFromSourceName(block.text);
    return {
      look: 'divider',
      tone: null,
      text: `${NATIVE_CHAT_NOTICE_COPY.forkedFrom} ${sourceName}`,
      forkedFrom: { sessionId: block.forkedFrom.sessionId, sourceName },
    };
  }
  // Orca 1.4.309: where an automatic switch moved the chat, read from Orca's own note (its item id and words).
  const move = readAutomaticSwitchMove(itemId, block.text);
  if (move) {
    return { look: 'divider', tone: null, text: automaticSwitchLabel(move) };
  }
  if (presentation === SENT_SESSION_REQUEST_PRESENTATION && block.sentSessionRequest) {
    const { purpose, recipient, subject } = block.sentSessionRequest;
    const heading = purpose === 'question' ? NATIVE_CHAT_NOTICE_COPY.asked : NATIVE_CHAT_NOTICE_COPY.handedTo;
    return { look: 'request', tone: null, text: block.text, request: { heading, recipient, subject } };
  }
  if (presentation === 'command-output') {
    return { look: 'command-output', tone: null, text: block.text };
  }
  if (isAgentSessionHostStatusPresentation(presentation)) {
    return { look: 'aside', tone: null, text: AGENT_SESSION_HOST_STATUS_COPY[presentation] };
  }
  if (presentation === 'plan-document') {
    return { look: 'plan', tone: null, text: block.text };
  }
  if (presentation === NATIVE_CHAT_STOPPED_BEFORE_START_PRESENTATION) {
    return { look: 'aside', tone: null, text: block.text };
  }
  // Orca stopped the reply, not the agent: stored red for clients that predate it, read as a notice.
  if (presentation === AGENT_SESSION_ORCA_STOP_PRESENTATION) {
    return { look: 'line', tone: 'notice', text: block.text, ...detailOf(block, block.text) };
  }
  const fallback =
    !block.failure &&
    !block.orcaStop &&
    (presentation === undefined || presentation === AGENT_SESSION_TURN_NOTICE_PRESENTATION) &&
    (block.tone === undefined || block.tone === 'notice')
      ? readClaudeModelFallbackFrame(block.providerFrame)
      : null;
  if (fallback) {
    return { look: 'aside', tone: null, text: claudeModelFallbackText(fallback) };
  }
  // Orca 1.4.309: a turn finishing on the account it started on, or a chat that couldn't move; faint, as Orca draws it.
  const accountSwitch =
    presentation === AGENT_SESSION_TURN_NOTICE_PRESENTATION && !block.failure
      ? readAgentAccountSwitchFrame(block.providerFrame)
      : null;
  if (accountSwitch) {
    return { look: 'aside', tone: null, text: accountSwitchNoticeText(accountSwitch) };
  }
  // Declared notification kinds select disclosure; prose and nested failures do not.
  if (presentation === undefined && !block.failure && !block.orcaStop) {
    const frame = block.providerFrame;
    const settled =
      frame?.provider === 'codex' && frame.kind === 'notification:guardianWarning'
        ? ({ tone: 'warning', agent: 'Codex', words: 'reported a safety review warning. View details.' } as const)
        : frame?.provider === 'claude' && frame.kind === 'message:system:permission_denied'
          ? ({ tone: 'error', agent: 'Claude', words: 'denied permission. View details.' } as const)
          : null;
    if (settled && frame) {
      const payload = frame.payload;
      const truncated = payload.truncated
        ? `Provider response truncated (original size: ${payload.byteLength} bytes).\n`
        : '';
      return {
        look: 'details',
        tone: settled.tone,
        text: `${context.agentName ?? settled.agent} ${settled.words}`,
        detail: `${block.text}${payload.head || truncated ? '\n\n' : ''}${truncated}${payload.head}`,
      };
    }
  }
  if (block.failure?.kind === 'providerRetrying') return retryNotice(block, context);
  if (block.failure || block.tone === 'error' || (block.providerFrame &&
      (block.tone === 'warning' || block.providerFrame.kind === 'notification:error'))) {
    return failureNotice(block, context);
  }
  return { look: 'line', tone: lineTone(block.tone), text: block.text, ...detailOf(block, block.text) };
}

function detailOf(block: TextBlock, text: string): { detail?: string } {
  const failureDetail = failureDetailText(block.failure);
  const detail = failureDetail?.trim() !== text.trim() ? failureDetail : undefined;
  const body = detailsBody(block, detail);
  return body ? { detail: body } : {};
}

/** A system row's blocks as its notice: its notice block, else its task rows, else a faint aside. */
function taskBlockWithLiveState(block: BackgroundTaskBlock, roster: LiveChildWork | undefined, itemId: string): BackgroundTaskBlock {
  if (!roster || block.settledAt !== undefined || block.state === 'done') return block;
  // Claude keys its journal item by provider task ID and invocation generation. Its journal and roster record
  // their timestamps separately, so an exact timestamp match can miss the very same invocation.
  const claudeKey = `orca:${encodeURIComponent(`claude-background-task:${block.taskId}`)}`;
  const generation = itemId === claudeKey ? 1
    : itemId.startsWith(`${claudeKey}%23`) ? Number(itemId.slice(claudeKey.length + 3)) : undefined;
  const child = roster.children?.find((row) => row.id === block.taskId || (row.providerId === block.taskId &&
    (generation === undefined || generation === row.invocation?.generation)));
  const task = roster.children?.some((row) => row.providerId === block.taskId)
    ? undefined
    : [...(roster.tasks ?? []), ...(roster.settledTasks ?? [])].find((row) => row.id === block.taskId);
  if (!child && !task) return block;
  return {
    ...block,
    state: child?.state ?? task?.state ?? block.state,
    tokens: child?.totalTokens ?? task?.totalTokens ?? block.tokens,
    startedAt: block.startedAt ?? task?.startedAt ?? child?.firstObservedAt,
    settledAt: child?.settledAt ?? block.settledAt,
  };
}

function noticeOfSystemBlocks(blocks: readonly Block[], context: OrcaNoticeContext, itemId: string): OrcaNotice | null {
  const notice = nativeChatNoticeBlock(blocks);
  if (notice) return noticeOfBlock(notice, context, itemId);
  const tasks = blocks.filter(isBackgroundTaskBlock);
  if (tasks.length > 0) {
    return {
      look: 'background-task',
      tone: null,
      text: nativeChatProseToMarkdown(withoutBackgroundTaskRows(blocks)),
      tasks: tasks.map((task) => backgroundTaskRun(taskBlockWithLiveState(task, context.childWork, itemId))),
    };
  }
  const text = nativeChatProseToMarkdown(blocks);
  const frame = blocks.find((block): block is TextBlock => isTextBlock(block) && block.providerFrame !== undefined);
  if (frame) {
    return { look: 'details', tone: null, text: frame.text || NATIVE_CHAT_NOTICE_COPY.details, ...detailOf(frame, frame.text) };
  }
  // "Conversation interrupted", a hook's words, a resolved prompt: faint, as Orca draws a system row.
  return text.trim() ? { look: 'aside', tone: null, text } : null;
}

/** An item's Orca body: as the server passed it through, else rebuilt from the ItemView an older server sent. */
function orcaBody(item: ItemView): Rec | null {
  const body = item.orca?.body;
  if (isRecord(body)) return body;
  if (typeof item.text !== 'string') return null;
  if (item.kind === 'status') return { kind: 'status', text: item.text };
  if (item.kind === 'message') return { kind: 'message', role: item.role, blocks: [{ type: 'text', text: item.text }] };
  return null;
}

/** The notice an item draws as: a status item, or a system message. Null when it is not one. */
export function noticeOfItem(item: ItemView, context: OrcaNoticeContext = {}): OrcaNotice | null {
  // A row Orca wrote itself: its notice, or a took-over turn's divider above the owner's goal.
  const host = hostDrawingOf(item);
  if (host) return host.drawing === 'notice' ? host.notice : host.drawing === 'owner' ? host.divider ?? null : null;
  const body = orcaBody(item);
  if (!body) return null;
  if (body.kind === 'status') {
    const block = statusBlock(body);
    return block ? noticeOfSystemBlocks([block], context, item.itemId) : null;
  }
  if (body.kind === 'message' && body.role === 'system') {
    return noticeOfSystemBlocks(readBlocks(body.blocks), context, item.itemId);
  }
  if (body.kind === 'approval') return finishedPage(body) ?? answerWithWords(body);
  return null;
}

/** A page the user opened and is through with, as the app told: "Sign-in finished · <what it was for>" (Orca 1.4.315). */
function finishedPage(body: Record<string, unknown>): OrcaNotice | null {
  const { subject, resolution } = body;
  if (!isRecord(subject) || subject.kind !== 'url' || typeof subject.completedAt !== 'number') return null;
  if (!isRecord(resolution) || resolution.state !== 'resolved' || resolution.selectedOptionId !== 'open') return null;
  const heading = NATIVE_CHAT_NOTICE_COPY.pageFinished;
  const about = typeof body.description === 'string' ? body.description.trim() : '';
  return { look: 'request', tone: null, text: about ? `${heading} · ${about}` : heading,
    request: { heading, recipient: '', subject: about, icon: 'done' } };
}

/** An answered request whose answer carried the user's words, as Orca 1.4.315's transcript keeps them: "You denied <tool>"
 *  with the words under it (its approval record), and for a plan the choice they went with (its receipt). An answer without
 *  words, and a request that still waits, draws no row. */
function answerWithWords(body: Record<string, unknown>): OrcaNotice | null {
  const resolution = isRecord(body.resolution) ? body.resolution : null;
  const said = typeof resolution?.feedback === 'string' ? resolution.feedback.trim() : '';
  if (resolution?.state !== 'resolved' || !said) return null;
  const words = (value: unknown) => (typeof value === 'string' ? value.trim() : '');
  const row = (heading: string, recipient: string, subject: string): OrcaNotice => ({
    look: 'answer', tone: null, text: `${heading} ${recipient}`, request: { heading, recipient, subject, icon: 'refused' }, said,
  });
  if (isRecord(body.subject) && body.subject.kind === 'plan') {
    const options: unknown[] = Array.isArray(body.options) ? body.options : [];
    const chosen = options.find((option) => isRecord(option) && option.id === resolution.selectedOptionId);
    return row(NATIVE_CHAT_NOTICE_COPY.answered, words(isRecord(chosen) ? chosen.label : null) || NATIVE_CHAT_NOTICE_COPY.plan, '');
  }
  return row(NATIVE_CHAT_NOTICE_COPY.denied, words(body.toolName) || words(body.title), commandOf(words(body.detail)));
}

/** A request's detail, or the command in it where the detail is the call's input (Orca's approval record). */
function commandOf(detail: string): string {
  try {
    const input: unknown = JSON.parse(detail);
    if (isRecord(input)) return [input.command, input.cmd].find((value): value is string => typeof value === 'string')?.trim() ?? '';
  } catch {
    // Plain words: the detail itself.
  }
  return detail.split('\n', 1)[0]!;
}

/** A usage-limit row: a status whose failure is the agent's usage limit (Orca's nativeChatUsageLimitOfRow). */
export function isUsageLimitItem(item: ItemView): boolean {
  const body = orcaBody(item);
  return body?.kind === 'status' && readFailure(body.failure)?.kind === 'usageLimitReached';
}

export function isProviderRetryItem(item: ItemView): boolean {
  const body = orcaBody(item);
  if (body?.kind === 'status') return readFailure(body.failure)?.kind === 'providerRetrying';
  return body?.kind === 'message' && body.role === 'system' &&
    nativeChatNoticeBlock(readBlocks(body.blocks))?.failure?.kind === 'providerRetrying';
}

/** Whether a notice is Orca's "Conversation interrupted" row. */
export function isInterruptedNotice(notice: OrcaNotice | null): boolean {
  return notice?.look === 'aside' && notice.text.split('\n\n').includes(NATIVE_CHAT_INTERRUPTED_STATUS_TEXT);
}

/** Read the durable turn outcome when the journal contains no explanatory row for it. */
export function turnOutcomeNotices(items: readonly ItemView[]): ItemView[] {
  if (!items.some((item) => item.liveTurn)) return [];
  const lastSequence = new Map<string, number>();
  const explained = new Set<string>();
  let precedingTurn: string | undefined;
  for (const item of [...items].sort((a, b) => (a.sequence ?? 0) - (b.sequence ?? 0))) {
    if (item.liveTurn) precedingTurn = item.itemId;
    else if (item.kind === 'message' && item.role === 'user') precedingTurn = undefined;
    const turn = item.liveTurn ? item.itemId : item.turnItemId;
    if (turn && item.sequence != null) lastSequence.set(turn, item.sequence);
    const body = orcaBody(item);
    const blocks = body?.kind === 'status' ? [readTextBlock(body)]
      : body?.kind === 'message' && body.role === 'system' ? readBlocks(body.blocks).filter(isTextBlock) : [];
    const relatedTurn = turn ?? precedingTurn;
    if (relatedTurn && blocks.some((block) => block.failure?.kind !== 'providerRetrying' &&
      (block.failure || block.orcaStop || (block.tone === 'error' && block.providerFrame?.kind === 'notification:error') ||
        (block.presentation === AGENT_SESSION_TURN_NOTICE_PRESENTATION && (block.tone === 'error' || block.tone === 'warning')) ||
        block.text === NATIVE_CHAT_INTERRUPTED_STATUS_TEXT || block.text === 'Cancellation requested.'))) {
      explained.add(relatedTurn);
    }
  }
  return items.flatMap((item) => {
    if (!item.liveTurn || explained.has(item.itemId)) return [];
    const verdict = turnVerdict(item.turn?.state ?? undefined, item.turn?.outcome);
    const text = verdict === 'failure' ? 'Turn failed.'
      : verdict === 'interruption' ? NATIVE_CHAT_INTERRUPTED_STATUS_TEXT
      : verdict === 'cancellation' ? 'Turn stopped.'
      : verdict === 'superseded' ? 'Turn replaced by a new message.'
      : verdict === 'unconfirmed' || item.turn?.state === 'unverifiable' ? 'Turn outcome could not be confirmed.'
      : null;
    if (!text) return [];
    return [{
      itemId: `turn-outcome:${item.itemId}`, kind: 'status', text, turnItemId: item.itemId,
      sequence: (lastSequence.get(item.itemId) ?? 0) + 0.5,
      orca: { body: { kind: 'status', text, ...(verdict === 'failure' ? { tone: 'error' } : {}) } },
    }];
  });
}
