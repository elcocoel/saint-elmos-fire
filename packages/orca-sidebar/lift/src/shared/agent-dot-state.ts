// Lifted from: orca src/shared/agent-dot-state.ts @ v1.4.310 (7c936cc5dd3f)
// Mode: verbatim
// Modifications: none
import type { AgentListStatus } from './agent-status/presentation/agent-list-status'

/** What an agent status dot shows; the host builds rows in it and each client draws them. */
export type AgentDotState = AgentListStatus
