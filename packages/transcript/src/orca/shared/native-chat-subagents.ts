// Ported from stablyai/orca v1.4.301:
//   src/shared/native-chat/transcript/subagents/native-chat-subagent-summary.ts (states, the group's summary and
//     clock, the frozen fallback sentences and their pattern, twins)
//   src/shared/native-chat/transcript/subagents/native-chat-subagent-items.ts (one row per subagent, revised at its
//     spawn position; siblings fold into one roster row at the first sibling; label ordinals)
//   src/shared/native-chat/transcript/subagents/native-chat-subagent-entry-detail.ts (what an entry says under its
//     name: the tool it runs, else what it last said; its role, model and effort)
//   src/shared/native-chat/transcript/subagents/native-chat-subagent-group-header.ts (the roster's headline, verdict,
//     alert, clock and tokens, and NATIVE_CHAT_SUBAGENT_GROUP_COPY)
//   src/shared/agent-session/options/model-catalog/model-id-label.ts and claude-model-list-probe.ts
//     (claude-opus-5-5 reads Opus 5.5)
//   src/shared/native-chat/native-chat-types.ts (the subagent and subagent-group blocks)
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes:
//   - Reads the blocks from an ItemView's Orca body (item.orca.body), a system message: Orca writes one per subagent
//     (its frozen sentence "Kicked off subagent <name>" beside a `subagent` block), and an older host a
//     `subagent-group` roster beside "Kicked off 2 subagents". Plain type guards instead of zod.
//   - The layout folds the rows (subagentFoldKeyOfItem, subagentRowOfItems) where Orca's projection did.
//   - English only (Orca's English records); the tool line is "Tool: input" without Orca's CLI rewording and its
//     Codex question-tool name; the effort's short name is Fire's (nativeChatLevelShortLabel).
//   - A system row that holds only a frozen sentence (no block: a host or a page that dropped it) is still a
//     subagent row, drawn from its words (`fallback`), never as raw text.
import type { ItemView } from '@elmo/orca-client/companion-api';
import { nativeChatLevelShortLabel } from '@elmo/ui/orca/shared/native-chat-session-option-labels';
import { formatContextTokenCount } from './native-chat-context-usage-summary';
import { formatNativeChatDuration } from './native-chat-turn-status';

// ─── Blocks ─────────────────────────────────────────────────────────────────

export const NATIVE_CHAT_SUBAGENT_STATES = ['working', 'idle', 'completed', 'failed', 'stopped', 'unverifiable'] as const;
export type OrcaSubagentState = (typeof NATIVE_CHAT_SUBAGENT_STATES)[number];

export type OrcaSubagentEntry = Readonly<{
  id: string;
  label: string;
  /** As the host wrote it; read through normalizeSubagentState. */
  state: string;
  tokens?: number;
  startedAt?: number;
  settledAt?: number;
  /** Time its earlier runs took, when a follow-up woke it again. */
  earlierRunsMs?: number;
  /** The child's role (Claude's `subagent_type`). */
  agentType?: string;
  model?: string;
  effort?: string;
  /** The tool it runs now. */
  operation?: Readonly<{ toolName: string; input?: string }>;
  /** What it said last; once settled, its result. */
  lastMessage?: string;
}>;

/** One subagent's own row, revised in place at its spawn position. */
export type OrcaSubagentBlock = OrcaSubagentEntry & Readonly<{ type: 'subagent'; groupId: string; parentId?: string }>;

/** A turn's subagents under one row (a roster). */
export type OrcaSubagentGroup = Readonly<{ groupId: string; agents: readonly OrcaSubagentEntry[] }>;

/** Shared durable/read bound for id, label and groupId. */
export const MAX_SUBAGENT_FIELD_CHARS = 512;

type Rec = Record<string, unknown>;
const isRecord = (value: unknown): value is Rec => typeof value === 'object' && value !== null && !Array.isArray(value);
const optNumber = (value: unknown): number | undefined => (typeof value === 'number' && Number.isFinite(value) ? value : undefined);
const optString = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined);
const bounded = (value: unknown): string | null =>
  typeof value === 'string' && value.length > 0 ? value.slice(0, MAX_SUBAGENT_FIELD_CHARS) : null;

function readEntry(value: Rec): OrcaSubagentEntry | null {
  const id = bounded(value.id);
  const label = typeof value.label === 'string' ? value.label.slice(0, MAX_SUBAGENT_FIELD_CHARS) : null;
  if (id === null || label === null) return null;
  const operation = isRecord(value.operation) && typeof value.operation.toolName === 'string'
    ? { toolName: value.operation.toolName, ...(typeof value.operation.input === 'string' ? { input: value.operation.input } : {}) }
    : undefined;
  const fields = {
    tokens: optNumber(value.tokens),
    startedAt: optNumber(value.startedAt),
    settledAt: optNumber(value.settledAt),
    earlierRunsMs: optNumber(value.earlierRunsMs),
    agentType: optString(value.agentType),
    model: optString(value.model),
    effort: optString(value.effort),
    operation,
    lastMessage: optString(value.lastMessage),
  };
  return {
    id,
    label,
    state: typeof value.state === 'string' ? value.state : 'unverifiable',
    ...Object.fromEntries(Object.entries(fields).filter(([, field]) => field !== undefined)),
  };
}

function readSubagentBlock(value: Rec): OrcaSubagentBlock | null {
  const entry = readEntry(value);
  const groupId = bounded(value.groupId);
  if (!entry || groupId === null) return null;
  const parentId = bounded(value.parentId);
  return { ...entry, type: 'subagent', groupId, ...(parentId !== null ? { parentId } : {}) };
}

function readSubagentGroup(value: Rec): OrcaSubagentGroup | null {
  const groupId = bounded(value.groupId);
  if (groupId === null || !Array.isArray(value.agents)) return null;
  const agents = value.agents.flatMap((agent) => (isRecord(agent) ? [readEntry(agent)].filter((e): e is OrcaSubagentEntry => e !== null) : []));
  return { groupId, agents };
}

/** A system message's blocks, as Orca wrote them; null for any other item. */
function systemBlocks(item: ItemView): readonly unknown[] | null {
  if (item.kind !== 'message' || item.role !== 'system') return null;
  const body = item.orca?.body;
  if (isRecord(body) && Array.isArray(body.blocks)) return body.blocks;
  return typeof item.text === 'string' ? [{ type: 'text', text: item.text }] : null;
}

const textOf = (block: unknown): string | null =>
  isRecord(block) && block.type === 'text' ? (typeof block.text === 'string' ? block.text : '') : null;

// ─── States and the group's summary ─────────────────────────────────────────

/** Only working is in flight; producers collapse started/interacted/pending/running/paused before writing. */
const TERMINAL_SUBAGENT_STATES = new Set<string>(['idle', 'completed', 'failed', 'stopped', 'unverifiable']);
/** The group's one-line verdict: the worst outcome wins; `completed` only when nothing else is left. */
const SETTLED_PRECEDENCE: readonly OrcaSubagentState[] = ['failed', 'stopped', 'unverifiable', 'idle', 'completed'];
/** Adverse outcomes show before all siblings settle, so failures stay visible during fan-out. */
const ADVERSE_PRECEDENCE: readonly OrcaSubagentState[] = ['failed', 'stopped', 'unverifiable'];

/** A state this build does not know reads as `unverifiable`, never as working: no row spins forever. */
export function normalizeSubagentState(state: string): OrcaSubagentState {
  if (state === 'working') return 'working';
  return TERMINAL_SUBAGENT_STATES.has(state) ? (state as OrcaSubagentState) : 'unverifiable';
}

export type OrcaSubagentGroupSummary = {
  total: number;
  working: number;
  settledState: OrcaSubagentState | null;
  settledCount: number;
  adverseState: OrcaSubagentState | null;
  adverseCount: number;
  tokens: number | null;
  clockStartedAt: number | null;
  settledAt: number | null;
};

export function summarizeSubagentGroup(agents: readonly OrcaSubagentEntry[]): OrcaSubagentGroupSummary {
  const counts = new Map<OrcaSubagentState, number>();
  let working = 0;
  let tokens: number | null = null;
  let settledAt: number | null = null;
  for (const agent of agents) {
    const state = normalizeSubagentState(agent.state);
    if (state === 'working') working += 1;
    else counts.set(state, (counts.get(state) ?? 0) + 1);
    if (typeof agent.tokens === 'number' && Number.isFinite(agent.tokens)) tokens = (tokens ?? 0) + agent.tokens;
    if (typeof agent.settledAt === 'number') settledAt = settledAt === null ? agent.settledAt : Math.max(settledAt, agent.settledAt);
  }
  const settledState = working > 0 ? null : (SETTLED_PRECEDENCE.find((state) => counts.has(state)) ?? null);
  const adverseState = ADVERSE_PRECEDENCE.find((state) => counts.has(state)) ?? null;
  return {
    total: agents.length,
    working,
    settledState,
    settledCount: settledState === null ? 0 : (counts.get(settledState) ?? 0),
    adverseState,
    adverseCount: adverseState === null ? 0 : (counts.get(adverseState) ?? 0),
    tokens,
    clockStartedAt: subagentClockStart(agents, working > 0 ? null : settledAt),
    settledAt: working > 0 ? null : settledAt,
  };
}

/** Where a subagent's clock starts: its earlier runs count as worked just before its latest one. */
export function subagentWorkStartedAt(agent: OrcaSubagentEntry): number | null {
  if (typeof agent.startedAt !== 'number') return null;
  const earlier = agent.earlierRunsMs;
  return agent.startedAt - (typeof earlier === 'number' && Number.isFinite(earlier) ? earlier : 0);
}

/** Every working run ends at now, so together they cover one span from the earliest of them; only settled time
 *  before that span adds to it. The group reads at least as long as any one agent, never longer than it worked. */
function subagentClockStart(agents: readonly OrcaSubagentEntry[], settledAt: number | null): number | null {
  const runs: [number, number][] = [];
  let liveFrom: number | null = null;
  for (const agent of agents) {
    if (typeof agent.startedAt !== 'number') continue;
    if (normalizeSubagentState(agent.state) === 'working') {
      liveFrom = liveFrom === null ? agent.startedAt : Math.min(liveFrom, agent.startedAt);
    } else if (typeof agent.settledAt === 'number') {
      runs.push([agent.startedAt, Math.max(agent.startedAt, agent.settledAt)]);
    }
  }
  const cutoff = liveFrom ?? Infinity;
  let covered = 0;
  let reach = -Infinity;
  for (const [start, end] of runs.sort((a, b) => a[0] - b[0])) {
    covered += Math.max(0, Math.min(end, cutoff) - Math.max(start, reach));
    reach = Math.max(reach, end);
  }
  let start = liveFrom !== null ? liveFrom - covered : settledAt === null || runs.length === 0 ? null : settledAt - covered;
  for (const agent of start === null ? [] : agents) {
    const own = subagentWorkStartedAt(agent);
    if (own === null || own === agent.startedAt) continue;
    if (normalizeSubagentState(agent.state) === 'working') {
      start = Math.min(start!, own);
      continue;
    }
    if (typeof agent.settledAt !== 'number') continue;
    const total = Math.max(0, agent.settledAt - own);
    if (liveFrom !== null) {
      // Only its work before the live span adds to it: the rest may overlap the live runs.
      start = Math.min(start!, liveFrom - Math.max(0, total - Math.max(0, agent.settledAt - liveFrom)));
    } else if (settledAt !== null) {
      start = Math.min(start!, settledAt - total);
    }
  }
  return start;
}

// ─── The frozen sentences (fallback twins) ──────────────────────────────────

/** One subagent's frozen sentence: "Kicked off" means no outcome was recorded yet, never current liveness. */
export function subagentFallbackText(block: Pick<OrcaSubagentEntry, 'label' | 'state'>): string {
  const state = normalizeSubagentState(block.state);
  if (state === 'working') return `Kicked off subagent ${block.label}`;
  const adverse = state === 'failed' || state === 'stopped' || state === 'unverifiable';
  return `Ran subagent ${block.label}${adverse ? ` (${state})` : ''}`;
}

/** A roster's frozen sentence: spawn and recorded outcomes only, never live counts. */
export function subagentGroupFallbackText(agents: readonly OrcaSubagentEntry[]): string {
  const { total, working, adverseState, adverseCount } = summarizeSubagentGroup(agents);
  const noun = total === 1 ? 'subagent' : 'subagents';
  const adverse = adverseState === null ? '' : ` (${adverseCount} ${adverseState})`;
  return `${working > 0 ? 'Kicked off' : 'Ran'} ${total} ${noun}${adverse}`;
}

/** The roster twin's shape (Orca's SUBAGENT_GROUP_FALLBACK_PATTERN, with the legacy "— N working" clause). */
const SUBAGENT_GROUP_FALLBACK_PATTERN =
  /^(?:Kicked off \d+ subagents?(?: — \d+ working)?|Ran \d+ subagents?)(?: \(\d+ [a-z][a-z-]*\))?$/;
/** One subagent's twin: "Kicked off subagent <name>", "Ran subagent <name>", "Ran subagent <name> (failed)". */
const SUBAGENT_FALLBACK_PATTERN = /^(?:Kicked off|Ran) subagent [^\n]+$/;

export function isSubagentGroupFallbackText(text: string): boolean {
  return SUBAGENT_GROUP_FALLBACK_PATTERN.test(text);
}

/** Either frozen sentence: what a host writes beside its subagent blocks for readers that cannot draw them. */
export function isSubagentFallbackText(text: string): boolean {
  return SUBAGENT_FALLBACK_PATTERN.test(text) || SUBAGENT_GROUP_FALLBACK_PATTERN.test(text);
}

// ─── An item as a subagent row ──────────────────────────────────────────────

export type OrcaSubagentRowSource =
  /** One subagent's own row (its block beside nothing but its twin): siblings fold into one roster. */
  | Readonly<{ kind: 'agent'; block: OrcaSubagentBlock }>
  /** A roster an older host wrote whole, and the row's own prose less the roster's twins. */
  | Readonly<{ kind: 'roster'; groups: readonly OrcaSubagentGroup[]; prose: string }>
  /** No block to draw: the frozen sentence alone, drawn as a quiet row from its words. */
  | Readonly<{ kind: 'fallback'; text: string }>;

const rowSources = new WeakMap<ItemView, OrcaSubagentRowSource | null>();

/** The subagent row a system message is, when it is one (Orca's subagentItemBlock and the roster's row content). */
export function subagentRowOfItem(item: ItemView): OrcaSubagentRowSource | null {
  if (rowSources.has(item)) return rowSources.get(item)!;
  const source = deriveRowSource(item);
  rowSources.set(item, source);
  return source;
}

function deriveRowSource(item: ItemView): OrcaSubagentRowSource | null {
  const blocks = systemBlocks(item);
  if (!blocks) return null;
  // One subagent's row: its block beside nothing but text (its twin).
  let agent: OrcaSubagentBlock | null = null;
  let onlyText = true;
  const groups: OrcaSubagentGroup[] = [];
  for (const block of blocks) {
    if (isRecord(block) && block.type === 'subagent' && agent === null) {
      agent = readSubagentBlock(block);
      if (!agent) onlyText = false;
    } else if (isRecord(block) && block.type === 'subagent-group') {
      const group = readSubagentGroup(block);
      if (group && group.agents.length > 0) groups.push(group); // an empty roster draws no row
      onlyText = false;
    } else if (textOf(block) === null) {
      onlyText = false;
    }
  }
  if (agent && onlyText) return { kind: 'agent', block: agent };
  if (groups.length > 0) {
    // Only a drawn roster replaces its frozen twin; genuine adjacent prose stays.
    const prose = blocks
      .map(textOf)
      .filter((text): text is string => text !== null && text.length > 0 && !isSubagentGroupFallbackText(text))
      .join('\n\n');
    return { kind: 'roster', groups, prose };
  }
  if (agent) return null;
  const texts = blocks.map(textOf);
  if (texts.some((text) => text === null)) return null;
  const sentence = (texts as string[]).map((text) => text.trim()).filter(Boolean);
  return sentence.length === 1 && isSubagentFallbackText(sentence[0]!) ? { kind: 'fallback', text: sentence[0]! } : null;
}

/** Group by spawning turn and parent: nested helpers keep their own row. Null for an item that is no subagent row;
 *  a roster or a frozen sentence is its own row (keyed by its item). */
export function subagentFoldKeyOfItem(item: ItemView): string | null {
  const source = subagentRowOfItem(item);
  if (!source) return null;
  if (source.kind !== 'agent') return `item:${item.itemId}`;
  const { groupId, parentId } = source.block;
  return parentId === undefined ? `group:${groupId}` : `group:${JSON.stringify([groupId, parentId])}`;
}

/** Disambiguate duplicate labels with ordinals that avoid existing names (a provider's own "Audit 2" included). */
export function disambiguateSubagentLabels(labels: readonly string[]): string[] {
  const taken = new Set<string>();
  const repeated = new Set<string>();
  for (const label of labels) {
    if (taken.has(label)) repeated.add(label);
    taken.add(label);
  }
  const claimed = new Set<string>();
  const nextOrdinal = new Map<string, number>();
  return labels.map((base) => {
    let label = base;
    if (repeated.has(label) && claimed.has(label)) {
      let ordinal = nextOrdinal.get(base) ?? 2;
      for (; taken.has(label) || claimed.has(label); ordinal++) label = `${base} ${ordinal}`;
      nextOrdinal.set(base, ordinal);
    }
    claimed.add(label);
    return label;
  });
}

/** What one drawn row holds: the rows of the items folded into it (Orca's foldSubagentItems' group row). */
export type OrcaSubagentRowView = Readonly<{
  /** The roster row's own prose (never a twin). */
  prose: string;
  groups: readonly OrcaSubagentGroup[];
  /** A frozen sentence with no block. */
  fallback: string | null;
}>;

/** The items one layout entry folded, as the row they draw. Siblings' blocks become one roster, labels told apart. */
export function subagentRowOfItems(items: readonly ItemView[]): OrcaSubagentRowView {
  const sources = items.map(subagentRowOfItem).filter((source): source is OrcaSubagentRowSource => source !== null);
  const agents = sources.flatMap((source) => (source.kind === 'agent' ? [source.block] : []));
  if (agents.length > 0) {
    const labels = disambiguateSubagentLabels(agents.map((agent) => agent.label));
    const entries = agents.map(({ type: _type, groupId: _groupId, parentId: _parentId, ...entry }, index) => ({ ...entry, label: labels[index]! }));
    return { prose: '', groups: [{ groupId: agents[0]!.groupId, agents: entries }], fallback: null };
  }
  const roster = sources.find((source) => source.kind === 'roster');
  if (roster?.kind === 'roster') return { prose: roster.prose, groups: roster.groups, fallback: null };
  const fallback = sources.find((source) => source.kind === 'fallback');
  return { prose: '', groups: [], fallback: fallback?.kind === 'fallback' ? fallback.text : null };
}

// ─── Words ──────────────────────────────────────────────────────────────────

export const NATIVE_CHAT_SUBAGENT_GROUP_COPY = {
  stateCompleted: 'completed',
  stateWorking: 'working',
  stateIdle: 'idle',
  stateFailed: 'failed',
  stateStopped: 'stopped',
  stateUnverifiable: 'status unavailable',
  stateUnverifiableCount: '{{count}} with status unavailable',
  started: { one: 'Kicked off {{count}} subagent', other: 'Kicked off {{count}} subagents' },
  ran: { one: 'Ran {{count}} subagent', other: 'Ran {{count}} subagents' },
  tokens: '{{value0}} tokens',
} as const;

/** The heading word for a state (NativeChatSubagentStatusIcon's label). */
export const SUBAGENT_STATE_HEADING: Record<OrcaSubagentState, string> = {
  completed: 'Completed',
  working: 'Working',
  idle: 'Idle',
  failed: 'Failed',
  stopped: 'Stopped',
  unverifiable: 'Status unavailable',
};

const SINGLE_STATE_WORDS: Record<OrcaSubagentState, string> = {
  completed: NATIVE_CHAT_SUBAGENT_GROUP_COPY.stateCompleted,
  working: NATIVE_CHAT_SUBAGENT_GROUP_COPY.stateWorking,
  idle: NATIVE_CHAT_SUBAGENT_GROUP_COPY.stateIdle,
  failed: NATIVE_CHAT_SUBAGENT_GROUP_COPY.stateFailed,
  stopped: NATIVE_CHAT_SUBAGENT_GROUP_COPY.stateStopped,
  unverifiable: NATIVE_CHAT_SUBAGENT_GROUP_COPY.stateUnverifiable,
};

/** Single-child verdicts omit the count; a group's include it, except completed, which means the whole group. */
export function subagentStateLabel(state: OrcaSubagentState, count: number, groupTotal: number): string {
  if (state === 'completed' || groupTotal <= 1) return SINGLE_STATE_WORDS[state];
  if (state === 'unverifiable') return NATIVE_CHAT_SUBAGENT_GROUP_COPY.stateUnverifiableCount.replace('{{count}}', String(count));
  return `${count} ${SINGLE_STATE_WORDS[state]}`;
}

export const subagentTokensText = (tokens: number): string =>
  NATIVE_CHAT_SUBAGENT_GROUP_COPY.tokens.replace('{{value0}}', formatContextTokenCount(tokens));

export type OrcaSubagentGroupHeader = {
  total: number;
  working: boolean;
  /** "Kicked off 2 subagents" while any child works, else "Ran 2 subagents". */
  headline: string;
  verdictState: OrcaSubagentState;
  verdict: string;
  /** An adverse outcome already recorded while siblings still work. */
  alertState: OrcaSubagentState | null;
  alert: string | null;
  clockStartedAt: number | null;
  settledAt: number | null;
  /** "12k tokens", or null when no child reported any. */
  tokens: string | null;
};

export function subagentGroupHeader(agents: readonly OrcaSubagentEntry[]): OrcaSubagentGroupHeader {
  const summary = summarizeSubagentGroup(agents);
  const working = summary.working > 0;
  const copy = working ? NATIVE_CHAT_SUBAGENT_GROUP_COPY.started : NATIVE_CHAT_SUBAGENT_GROUP_COPY.ran;
  const headline = (summary.total === 1 ? copy.one : copy.other).replace('{{count}}', String(summary.total));
  const verdictState: OrcaSubagentState = working ? 'working' : (summary.settledState ?? 'idle');
  const verdict = working
    ? subagentStateLabel('working', summary.working, summary.total)
    : subagentStateLabel(verdictState, summary.settledCount, summary.total);
  const alertState = working ? summary.adverseState : null;
  const alert = alertState === null ? null : subagentStateLabel(alertState, summary.adverseCount, summary.total);
  // A settled child with no end time makes the group's length unknown.
  const runLengthUnknown = agents.some((agent) => normalizeSubagentState(agent.state) !== 'working' && typeof agent.settledAt !== 'number');
  const clockStartedAt = !runLengthUnknown && (working || summary.settledAt !== null) ? summary.clockStartedAt : null;
  return {
    total: summary.total,
    working,
    headline,
    verdictState,
    verdict,
    alertState,
    alert,
    clockStartedAt,
    settledAt: summary.settledAt,
    tokens: summary.tokens !== null ? subagentTokensText(summary.tokens) : null,
  };
}

/** A settled run's length ("8m 51s"); null while it works (live time is not drawn here) or when unknown. */
export function settledRunText(startedAt: number | null, settledAt: number | null): string | null {
  if (startedAt === null || settledAt === null) return null;
  return formatNativeChatDuration(Math.max(0, (settledAt - startedAt) / 1000));
}

/** What the subagent said, without the markdown marks a plain line can't render. */
export function subagentMessageText(markdown: string): string {
  const spans: string[] = [];
  let sentinel = 0xe000;
  while (markdown.includes(String.fromCharCode(sentinel))) sentinel += 1;
  const mark = String.fromCharCode(sentinel);
  const masked = markdown.replace(/(`+)([^`]|[^`][\s\S]*?[^`])\1(?!`)/g, (_, _ticks: string, code: string) => {
    spans.push(code);
    return `${mark}${spans.length - 1}${mark}`;
  });
  return masked
    .replace(/^\s*(?:```|~~~).*$/gm, '')
    .replace(/!?\[([^[\]]*)\]\((?:(?:[^()\\\s]|\\.|\((?:[^()\\\s]|\\.)*\))*|[^)]*)\)/g, '$1')
    .replace(/^\s{0,3}(?:#{1,6}\s+|>\s?|[-*+]\s+)/gm, '')
    .replace(/[`*~]|__/g, '')
    .replace(new RegExp(`${mark}(\\d+)${mark}`, 'g'), (_, at: string) => spans[Number(at)] ?? '')
    .trim();
}

/** A settled subagent's result as the row shows it: its last message without markdown marks. The host keeps a capped
 *  excerpt with its line breaks folded, so a heading's marks can sit mid-text; they go too. */
export function subagentResultText(markdown: string): string {
  return subagentMessageText(markdown).replace(/(^|\s)#{1,6}\s+/g, '$1').trim();
}

/** While it works: the tool it runs ("Bash: ls"), else what it last said, on one line. */
export function subagentEntryDetail(entry: OrcaSubagentEntry): string | null {
  const working = normalizeSubagentState(entry.state) === 'working';
  const tool = working && entry.operation ? entry.operation.toolName.trim() : '';
  const input = working && entry.operation ? (entry.operation.input?.trim() ?? '') : '';
  const operation = tool && input ? `${tool}: ${input}` : tool;
  const text = operation || subagentMessageText(entry.lastMessage ?? '')
    .replace(/:\s*\n\s*/g, ': ')
    .replace(/\s*\n\s*/g, ' · ')
    .replace(/\s+/g, ' ');
  return text || null;
}

/** Model ids read as their names: claude-opus-5-5 is "Opus 5.5", gpt-5.5 "GPT-5.5". */
export function subagentModelLabel(model: string): string {
  const id = model.trim().replace(/-\d{8}(?=$|\[)/, '');
  const label = id
    .replace(/(^|[/-])([a-z]+-)((?:[1-9]\d|\d)(?:-(?:[1-9]\d|\d))+)(?=$|[-/[])/gi,
      (match: string, start: string, name: string, version: string) =>
        /^\d\d(?:-\d\d)+$/.test(version) ? match : `${start}${name}${version.replace(/-/g, '.')}`)
    .replace(/\[(\d+[km])\]$/i, (_: string, size: string) => ` (${size.toUpperCase()} context)`)
    .split(/[/-]/)
    .filter(Boolean)
    .map((part) => (/^gpt$/i.test(part) ? 'GPT' : part.length <= 3 && /^\d/.test(part) ? part.toUpperCase() : part.charAt(0).toUpperCase() + part.slice(1)))
    .join(' ');
  return label.replace(/^Claude (?=[a-z])/i, '').replace(/^GPT (\d)/, 'GPT-$1');
}

/** `general-purpose` reads "General purpose"; Codex's bare `default` role says nothing. */
export function subagentRoleLabel(agentType: string | undefined): string | null {
  const words = agentType?.replace(/[-_]+/g, ' ').trim();
  return words && words !== 'default' ? words.charAt(0).toUpperCase() + words.slice(1) : null;
}

/** "General purpose · Opus 5.5 · XHigh": its role, the model it runs on and its effort, from what the host reported. */
export function subagentFacts(entry: OrcaSubagentEntry): string | null {
  const parts = [
    subagentRoleLabel(entry.agentType),
    entry.model?.trim() ? subagentModelLabel(entry.model) : null,
    entry.effort?.trim() ? nativeChatLevelShortLabel(entry.effort.trim()) : null,
  ].filter((part): part is string => part !== null);
  return parts.length > 0 ? parts.join(' · ') : null;
}

/** One subagent's line: its state word, its run's length once settled, its tokens ("completed · 8m 51s · 243.5k tokens"). */
export function subagentEntryStatus(entry: OrcaSubagentEntry): string {
  const state = normalizeSubagentState(entry.state);
  const run = state === 'working' ? null : settledRunText(subagentWorkStartedAt(entry), entry.settledAt ?? null);
  return [SINGLE_STATE_WORDS[state], run, typeof entry.tokens === 'number' ? subagentTokensText(entry.tokens) : null]
    .filter((part): part is string => part !== null)
    .join(' · ');
}

/** A roster's line after its headline: "2 working +1 failed · 1.2M tokens", "completed · 12m 3s · 1.2M tokens". */
export function subagentGroupStatus(header: OrcaSubagentGroupHeader): string {
  const verdict = header.alert === null ? header.verdict : `${header.verdict} +${header.alert}`;
  const run = header.working ? null : settledRunText(header.clockStartedAt, header.settledAt);
  return [verdict, run, header.tokens].filter((part): part is string => part !== null).join(' · ');
}
