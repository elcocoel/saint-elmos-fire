// Ported from stablyai/orca @ ccd4592:
//   src/shared/native-chat/transcript/native-chat-turn-status.ts
//     (NATIVE_CHAT_TURN_STATUS_COPY, formatNativeChatDuration, describeNativeChatTurnStatus and its verdict keys)
//   src/shared/agent-session/view/structured-agent-session-turn-timing.ts
//     (readTiming, structuredAgentTurnOrigin, completedStructuredAgentTurnSeconds: a turn's worked time from
//     the host's own clock, not waiting behind the previous turn)
//   src/shared/native-chat/transcript/native-chat-reasoning-row.ts
//     (nativeChatReasoningHeadline: "Reasoning", "Thought", "Thought for 4s")
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes (Fire): English only; the turn and reasoning rows are read from
//   the companion's ItemView (`item.orca`, Orca's journal item passed through by the server); the verdict is
//   read from the turn's own state and outcome (Orca's agentTurnVerdict, reduced to the values its journal
//   writes); submissions (optimistic sends) are not tracked, as the companion has none.
import type { ItemView } from '@elmo/orca-client/companion-api';

export const NATIVE_CHAT_TURN_STATUS_COPY = {
  workingFor: (d: string) => `Working for ${d}`,
  workedFor: (d: string) => `Worked for ${d}`,
  interruptedAfter: (d: string) => `Interrupted after ${d}`,
  failedAfter: (d: string) => `Failed after ${d}`,
  toggleDetails: 'Toggle turn details',
  responding: 'Agent is responding',
} as const;

export type AgentTurnOutcome = 'success' | 'cancellation' | 'superseded' | 'failure' | 'interruption' | 'unconfirmed';

/** Format turn time without exposing an ever-growing raw seconds count. */
export function formatNativeChatDuration(seconds: number): string {
  const totalSeconds = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0;
  if (totalSeconds < 60) return `${totalSeconds}s`;
  const minutes = Math.floor(totalSeconds / 60);
  const remainingSeconds = totalSeconds % 60;
  if (minutes < 60) return `${minutes}m ${remainingSeconds}s`;
  const hours = Math.floor(minutes / 60);
  return `${hours}h ${minutes % 60}m ${remainingSeconds}s`;
}

export type TurnStatusKey = 'workingFor' | 'workedFor' | 'interruptedAfter' | 'failedAfter';

/** The turn bar's copy key and duration: the running clock, then the settled one. */
export function describeNativeChatTurnStatus({
  workedSeconds,
  elapsedSeconds,
  verdict,
}: {
  workedSeconds?: number | null;
  elapsedSeconds: number;
  verdict?: AgentTurnOutcome;
}): { key: TurnStatusKey; duration: string } {
  return workedSeconds != null
    ? { key: settledTurnStatusKey(verdict), duration: formatNativeChatDuration(workedSeconds) }
    : { key: 'workingFor', duration: formatNativeChatDuration(elapsedSeconds) };
}

function settledTurnStatusKey(verdict: AgentTurnOutcome | undefined): 'workedFor' | 'interruptedAfter' | 'failedAfter' {
  switch (verdict) {
    case 'cancellation':
    case 'superseded':
      return 'interruptedAfter';
    case 'failure':
      return 'failedAfter';
    default:
      return 'workedFor';
  }
}

export function turnStatusLabel(key: TurnStatusKey, duration: string): string {
  return NATIVE_CHAT_TURN_STATUS_COPY[key](duration);
}

// ── a turn's timing, from Orca's turn item ────────────────────────────────

export type StructuredAgentTurnTiming = {
  state: string;
  startedAt: number;
  requestedAt?: number;
  completedAt?: number;
  durationMs?: number;
  /** The previous turn's end for a send queued behind it. */
  queuedUntil?: number;
  observedAt: number;
  verdict?: AgentTurnOutcome;
};

const OUTCOMES = new Set<AgentTurnOutcome>(['success', 'cancellation', 'superseded', 'failure', 'interruption', 'unconfirmed']);

function num(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/** Orca's agentTurnVerdict, from what the journal writes: the outcome, else an interrupted or failed state. */
export function turnVerdict(state: string | undefined, outcome: unknown): AgentTurnOutcome | undefined {
  if (typeof outcome === 'string' && OUTCOMES.has(outcome as AgentTurnOutcome)) return outcome as AgentTurnOutcome;
  if (state === 'interrupted') return 'interruption';
  if (state === 'failed') return 'failure';
  return undefined;
}

/** Orca's readTiming over a turn ItemView; null when the host gave the turn no start. */
export function readTurnTiming(item: ItemView, precedingTurnEndedAt: number | undefined): StructuredAgentTurnTiming | null {
  const body = item.orca?.body as Record<string, unknown> | undefined;
  if (!body || body.kind !== 'turn') return null;
  const startedAt = num(body.startedAt);
  if (startedAt === undefined || startedAt <= 0) return null;
  const requestedAt = num(body.requestedAt);
  const completedAt = num(body.completedAt);
  const durationMs = num(body.durationMs);
  const state = typeof body.state === 'string' ? body.state : 'running';
  const requested = requestedAt !== undefined && requestedAt > 0 ? requestedAt : undefined;
  const end = completedAt !== undefined && completedAt >= startedAt ? completedAt : undefined;
  const measured = durationMs !== undefined && durationMs >= 0 ? durationMs : undefined;
  const verdict = turnVerdict(state, body.outcome);
  const queuedUntil = precedingTurnEndedAt === undefined ? undefined : Math.min(precedingTurnEndedAt, startedAt);
  return {
    state,
    startedAt,
    ...(requested !== undefined ? { requestedAt: requested } : {}),
    ...(end !== undefined ? { completedAt: end } : {}),
    ...(measured !== undefined ? { durationMs: measured } : {}),
    ...(requested !== undefined && queuedUntil !== undefined && queuedUntil > requested ? { queuedUntil } : {}),
    observedAt: num(item.orca?.observedAt) ?? num(item.observedAt) ?? startedAt,
    ...(verdict ? { verdict } : {}),
  };
}

/** Queued time, else the opening send, else the provider's start: never the wait behind the prior turn. */
export function structuredAgentTurnOrigin(timing: StructuredAgentTurnTiming): number {
  return timing.queuedUntil ?? timing.requestedAt ?? timing.startedAt;
}

/** Whole seconds a settled turn ran, or null when the host never observed its end. */
export function completedStructuredAgentTurnSeconds(timing: StructuredAgentTurnTiming | null | undefined): number | null {
  if (!timing || (timing.state !== 'completed' && timing.state !== 'interrupted' && timing.state !== 'failed')) return null;
  if (timing.requestedAt !== undefined && timing.completedAt !== undefined) {
    return Math.max(0, Math.floor((timing.completedAt - structuredAgentTurnOrigin(timing)) / 1000));
  }
  if (timing.durationMs !== undefined) return Math.floor(timing.durationMs / 1000);
  return timing.completedAt !== undefined
    ? Math.max(0, Math.floor((timing.completedAt - structuredAgentTurnOrigin(timing)) / 1000))
    : null;
}

/** One turn's bar: where it anchors (Orca: the opening user row, else the turn record itself) and its clock. */
export type TurnBar = {
  turnItemId: string;
  anchorItemId: string;
  /** The host's origin for a running clock (ms, the host's clock; Orca and the companion share a machine). */
  startedAt: number | null;
  /** Null while the turn runs or when its end was never observed. */
  workedSeconds: number | null;
  running: boolean;
  verdict?: AgentTurnOutcome;
  /** The wall-clock moment the bar shows: when a settled turn's reply finished, when a working turn started. */
  clockAt: number | null;
};

/** Every turn's bar, in journal order: Orca's one-pass scan, each turn's wait behind the previous excluded. */
export function selectTurnBars(items: readonly ItemView[]): Map<string, TurnBar> {
  const bars = new Map<string, TurnBar>();
  let precedingTurnEndedAt: number | undefined;
  const ordered = [...items].sort((a, b) => (a.sequence ?? 0) - (b.sequence ?? 0));
  for (const item of ordered) {
    if (item.kind !== 'turn') continue;
    const body = (item.orca?.body ?? {}) as Record<string, unknown>;
    const timing = readTurnTiming(item, precedingTurnEndedAt);
    precedingTurnEndedAt = timing?.completedAt ?? num(item.orca?.observedAt) ?? precedingTurnEndedAt;
    const state = typeof body.state === 'string' ? body.state : (item.turn?.state ?? null);
    const running = state === 'running' || (state === null && !item.turn?.outcome);
    const anchor = typeof body.userItemId === 'string' && body.userItemId ? body.userItemId : item.itemId;
    bars.set(item.itemId, {
      turnItemId: item.itemId,
      anchorItemId: anchor,
      startedAt: timing ? structuredAgentTurnOrigin(timing) : null,
      workedSeconds: running ? null : completedStructuredAgentTurnSeconds(timing),
      running,
      ...(timing?.verdict ? { verdict: timing.verdict } : {}),
      clockAt: running ? (timing?.startedAt ?? null) : (timing?.completedAt ?? null),
    });
  }
  return bars;
}

// ── the turn bar's clock (Fire) ───────────────────────────────────────────

const DAY_MS = 86_400_000;

function startOfDay(at: number): number {
  const day = new Date(at);
  day.setHours(0, 0, 0, 0);
  return day.getTime();
}

/** Whole calendar days from `at`'s day back from `now`'s: 0 today, 1 yesterday. */
function calendarDaysAgo(at: number, now: number): number {
  return Math.round((startOfDay(now) - startOfDay(at)) / DAY_MS);
}

/**
 * The time on the turn bar's right: "14:32" (or "2:32 PM") today, "Tue 14:32" within the past week, the date
 * ("Nov 28", with the year when it isn't this one) before that. Hours follow the locale's 12/24 h; `title` is
 * the whole date and time for the hover.
 */
export function formatTurnClock(
  at: number,
  now: number = Date.now(),
  locale?: string | string[],
): { text: string; title: string; iso: string } {
  const date = new Date(at);
  const time = new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit' }).format(date);
  const days = calendarDaysAgo(at, now);
  const text =
    days <= 0
      ? time
      : days < 7
        ? `${new Intl.DateTimeFormat(locale, { weekday: 'short' }).format(date)} ${time}`
        : new Intl.DateTimeFormat(locale, {
            month: 'short',
            day: 'numeric',
            ...(date.getFullYear() !== new Date(now).getFullYear() ? { year: 'numeric' } : {}),
          }).format(date);
  const title = new Intl.DateTimeFormat(locale, { dateStyle: 'full', timeStyle: 'short' }).format(date);
  return { text, title, iso: date.toISOString() };
}

// ── reasoning headline ────────────────────────────────────────────────────

export type NativeChatReasoningHeadline = { kind: 'reasoning' } | { kind: 'thought' } | { kind: 'thoughtFor'; duration: string };

/** `live`: the row is drawn inside its working turn. */
export function nativeChatReasoningHeadline(
  message: { state?: string; completedAt?: number; timestamp: number | null },
  { live }: { live: boolean },
): NativeChatReasoningHeadline {
  if (message.state === undefined || (live && message.state !== 'completed')) return { kind: 'reasoning' };
  if (message.state !== 'completed' || message.completedAt === undefined || message.timestamp === null) return { kind: 'thought' };
  return { kind: 'thoughtFor', duration: formatNativeChatDuration(Math.max(1, (message.completedAt - message.timestamp) / 1000)) };
}

export function nativeChatReasoningHeadlineText(headline: NativeChatReasoningHeadline): string {
  return headline.kind === 'thoughtFor' ? `Thought for ${headline.duration}` : headline.kind === 'thought' ? 'Thought' : 'Reasoning';
}

/** A reasoning ItemView's headline facts: its own state and end, from its start (observedAt). */
export function reasoningFacts(item: ItemView): { state?: string; completedAt?: number; timestamp: number | null } {
  const body = (item.orca?.body ?? {}) as Record<string, unknown>;
  return {
    ...(typeof body.state === 'string' ? { state: body.state } : {}),
    ...(num(body.completedAt) !== undefined ? { completedAt: num(body.completedAt) } : {}),
    timestamp: num(item.orca?.observedAt) ?? num(item.observedAt) ?? null,
  };
}
