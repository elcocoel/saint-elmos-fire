// The chat's context readout, as Orca 1.4.309 draws its ring and card.
// Lifted verbatim (the logic): src/shared/agent-session/conversation-context/structured-agent-session-context-usage.ts
//   (selectStructuredAgentSessionContextUsage: the newest facts, a report, a percentage alone, an estimate against the
//   newest window) and src/shared/native-chat/native-chat-context-usage-summary.ts (summarizeContextUsage, the ring's
//   readout, the rows' keys, token counts).
// Ported glue: src/renderer/src/components/native-chat/usage/NativeChatContextUsageRing.tsx :103-112 (the percent to
//   0.1, the label with or without tokens), :114-116 (counted and deferred rows apart), :199 (the card's head
//   "used/window (x%)" or "x%"), :208 and :218 (the deferred and estimate notes).
//   use-structured-agent-session-context-usage.ts: Orca reads its loaded journal rows; Fire's page holds the latest turn
//   only, so its facts go in as the live facts beside the host's whole-journal answer (`support`).
//   Orca admits a context fact only when its own schema does (agent-session-turn-record.ts :77,
//   journal-domain-item-normalization.ts :72: isAdmissibleAgentSessionContextUsage); Fire reads the facts off the wire, so
//   the same check runs here and a fact Orca would drop is dropped (a report without its categories, say).
import type { AgentSessionContextUsage } from '../lift/src/shared/agent-session/conversation-context/agent-session-context-usage'
import { isAdmissibleAgentSessionContextUsage } from '../lift/src/shared/agent-session/conversation-context/agent-session-context-usage-schema'
import { selectStructuredAgentSessionContextUsage } from '../lift/src/shared/agent-session/conversation-context/structured-agent-session-context-usage'
import type { AgentSessionOptionsResult } from '../lift/src/shared/agent-session/options/protocol/agent-session-options-result'
import {
  contextUsageRingReadout,
  formatContextTokenCount,
  keyContextUsageRows,
  summarizeContextUsage,
  type NativeChatContextUsageSummary
} from '../lift/src/shared/native-chat/native-chat-context-usage-summary'

export { contextUsageRingReadout, formatContextTokenCount, keyContextUsageRows, summarizeContextUsage }
export type { NativeChatContextUsageSummary }

export const CONTEXT_USAGE_COPY = {
  title: 'Context',
  deferredNote: 'Loaded on demand. Not counted in the used total.',
  estimated: 'Estimated from the last response.'
} as const

/** Orca's summary for a chat: the host's answer (agentSession.options contextUsage) and the latest turn's facts. */
export function chatContextUsage(
  support: AgentSessionOptionsResult['contextUsage'] | null | undefined,
  latestTurnFacts?: AgentSessionContextUsage | null
): NativeChatContextUsageSummary | null {
  const host = support && isAdmissibleAgentSessionContextUsage(support.current) ? support : undefined
  const live = latestTurnFacts && isAdmissibleAgentSessionContextUsage(latestTurnFacts) ? latestTurnFacts : null
  const usage = selectStructuredAgentSessionContextUsage([], host, null, live)
  return usage ? summarizeContextUsage(usage) : null
}

/** The ring's and the card's words. */
export function contextUsageWords(usage: NativeChatContextUsageSummary): {
  percent: string
  label: string
  head: string
} {
  const { tokens } = contextUsageRingReadout(usage)
  const percent = String(Math.round(usage.percentage * 10) / 10)
  return {
    percent,
    label: tokens
      ? `Context ${tokens.used} of ${tokens.window} tokens, ${percent}% used`
      : `Context ${percent}% used`,
    head: tokens ? `${tokens.used}/${tokens.window} (${percent}%)` : `${percent}%`
  }
}

/** The card's rows: those counted in the used total, and those loaded on demand (shown in tokens). */
export function contextUsageRowGroups(usage: NativeChatContextUsageSummary): {
  counted: ReturnType<typeof keyContextUsageRows>
  deferred: ReturnType<typeof keyContextUsageRows>
} {
  const rows = keyContextUsageRows(usage.rows)
  return { counted: rows.filter(({ row }) => !row.deferred), deferred: rows.filter(({ row }) => row.deferred) }
}
