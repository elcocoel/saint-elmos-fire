// Lifted from: orca src/shared/agent-session/agent-session-turn-activity-wire.ts @ v1.4.310 (7c936cc5dd3f)
// Mode: verbatim
// Modifications: none
export type AgentSessionTurnRetryKind = 'rate_limited' | 'server_error'

export type AgentSessionTurnRetryActivity = {
  kind: AgentSessionTurnRetryKind
  attempt?: number
  maxAttempts?: number
  /** Host wall-clock epoch ms when the next retry is scheduled; absent when the provider gives no delay. */
  retryAt?: number
  /** Raw provider error message for the hover tooltip. */
  rawMessage?: string
}

export type AgentSessionTurnActivity = {
  turnId: string
  text: string
  /** Structured provider retry status; older hosts omit it and older clients fall back to `text`. */
  retry?: AgentSessionTurnRetryActivity
}
