// Lifted from: orca src/shared/agent-session/view/agent-session-status-slept-at.ts @ v1.4.310 (7c936cc5dd3f)
// Mode: verbatim
// Modifications: none
import type { AgentSessionStatusSummary } from '../agent-session-wire'

export type AgentSessionSleepFields = Pick<
  AgentSessionStatusSummary,
  'sleptAt' | 'hostExecutionOwned'
>

/** The Sleep mark clients honor: a chat the host is executing is awake whatever its record says. */
export function agentSessionStatusSleptAt(summary: AgentSessionSleepFields): number | null {
  return summary.hostExecutionOwned ? null : (summary.sleptAt ?? null)
}
