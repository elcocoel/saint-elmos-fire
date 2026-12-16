// Ported from stablyai/orca @ ccd4592: src/shared/native-chat/native-chat-context-usage-summary.ts
//   (summarizeContextUsage, contextUsageRingReadout, keyContextUsageRows, formatContextTokenCount)
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes: the input is the companion server's context view (orca_chat._context_view: Orca's
//   contextUsage.current from agentSession.options, with its categories) instead of Orca's
//   StructuredAgentContextUsage; the logic is Orca's.

export type ContextUsageCategory = Readonly<{ name: string; tokens: number; deferred?: boolean }>;

/** What the server sends for a chat's context (GET /api/chats/{id}/options → context). */
export type ContextUsageInput = Readonly<{
  usedTokens: number;
  windowTokens: number;
  percentage: number;
  estimated?: boolean;
  kind?: string | null;
  categories?: readonly ContextUsageCategory[];
}>;

/** Reduce provider context breakdowns to the rows shown by the composer ring. */
export type NativeChatContextUsageSummary = {
  usedTokens: number;
  windowTokens: number;
  percentage: number;
  estimated: boolean;
  /** Largest first, as a share of the window; empty rows are dropped. */
  rows: readonly { name: string; tokens: number; percentage: number }[];
};

/** Past this the window is nearly spent, so the ring turns red to say so. */
const CRITICAL_PERCENTAGE = 90;

/** What a ring draws: its fill clamped to 0-100, the red state, and the token counts as shown. */
export function contextUsageRingReadout(usage: NativeChatContextUsageSummary): {
  filled: number;
  critical: boolean;
  used: string;
  window: string;
} {
  return {
    filled: Math.min(Math.max(usage.percentage, 0), 100),
    critical: usage.percentage >= CRITICAL_PERCENTAGE,
    used: formatContextTokenCount(usage.usedTokens),
    window: formatContextTokenCount(usage.windowTokens),
  };
}

function rowPercentage(tokens: number, windowTokens: number): number {
  return windowTokens > 0 ? Math.round((tokens / windowTokens) * 1000) / 10 : 0;
}

export function summarizeContextUsage(usage: ContextUsageInput): NativeChatContextUsageSummary {
  const estimated = usage.estimated ?? usage.kind !== 'report';
  return {
    usedTokens: usage.usedTokens,
    windowTokens: usage.windowTokens,
    percentage: usage.percentage,
    estimated,
    // Orca: an estimate has no breakdown.
    rows: (estimated ? [] : (usage.categories ?? []))
      .filter((row) => row.tokens > 0)
      .map((row) => ({
        name: row.name,
        tokens: row.tokens,
        percentage: rowPercentage(row.tokens, usage.windowTokens),
      }))
      .sort((left, right) => right.tokens - left.tokens),
  };
}

/** The CLI can repeat a category name, so a row's key counts which repeat it is. */
export function keyContextUsageRows(
  rows: NativeChatContextUsageSummary['rows'],
): { key: string; row: NativeChatContextUsageSummary['rows'][number] }[] {
  const seen = new Map<string, number>();
  return rows.map((row) => {
    const repeat = seen.get(row.name) ?? 0;
    seen.set(row.name, repeat + 1);
    return { key: `${repeat}:${row.name}`, row };
  });
}

/** `18.6k`, `981.4k`, `1M`: capital M, since a lowercase one reads as minutes. */
export function formatContextTokenCount(tokens: number): string {
  const safe = Math.max(0, tokens);
  // Compared after rounding, so 999,960 reads `1M` rather than `1000k`.
  if (Math.round(safe / 100) >= 10_000) {
    return `${trimZero((safe / 1_000_000).toFixed(1))}M`;
  }
  if (safe >= 1_000) {
    return `${trimZero((safe / 1_000).toFixed(1))}k`;
  }
  return String(Math.round(safe));
}

function trimZero(value: string): string {
  return value.endsWith('.0') ? value.slice(0, -2) : value;
}
