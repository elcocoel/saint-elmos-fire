// Lifted from: orca src/shared/agent-status/child-work/agent-status-child-work-freshness.ts @ v1.4.309 (6c21a7f1b26f)
// Mode: verbatim
// Modifications: none
import type { AgentChildWorkMembership, AgentChildWorkState } from './agent-status-child-work'

export type AgentChildWorkFreshnessInput = {
  state: AgentChildWorkState
  membership: AgentChildWorkMembership
  parentEvidenceFresh: boolean
  transportObservation: 'live' | 'unverifiable'
}

/** One decay rule for CLI and structured children; freshness never rewrites settled history. */
export function resolveAgentChildWorkFreshness(
  input: AgentChildWorkFreshnessInput
): AgentChildWorkState {
  if (input.membership === 'settled' || input.state === 'idle' || input.state === 'done') {
    return input.state
  }
  return input.parentEvidenceFresh && input.transportObservation === 'live'
    ? input.state
    : 'unverifiable'
}
