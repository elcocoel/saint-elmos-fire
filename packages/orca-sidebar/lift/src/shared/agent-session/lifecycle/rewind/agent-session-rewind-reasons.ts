// Lifted from: orca src/shared/agent-session/lifecycle/rewind/agent-session-rewind-reasons.ts @ v1.4.310 (7c936cc5dd3f)
// Mode: verbatim
// Modifications: none
export const AGENT_SESSION_REWIND_REASONS = [
  'unsupported',
  'history-not-paginated',
  'busy',
  'stale-epoch',
  'invalid-target',
  'history-limit',
  'provider-refused',
  'proof-mismatch',
  'outcome-unknown',
  'checkpoint-unavailable',
  'workspace-busy',
  'git-index-locked',
  'file-restore-failed'
] as const
export type AgentSessionRewindReason = (typeof AGENT_SESSION_REWIND_REASONS)[number]
