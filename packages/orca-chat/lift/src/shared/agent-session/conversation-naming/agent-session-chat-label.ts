// Lifted from: orca src/shared/agent-session/conversation-naming/agent-session-chat-label.ts @ v1.4.309 (6c21a7f1b26f)
// Mode: verbatim
// Modifications: none
import type { AgentType } from '../../agent-status/contracts/agent-status-types'
import { formatAgentTypeLabel } from '../../agent-status/presentation/agent-type-label'

/** Use the shared name table so unknown agents retain their own name instead of becoming Codex. */
export function defaultAgentChatLabel(agent: AgentType | null | undefined): string {
  return `${formatAgentTypeLabel(agent)} Chat`
}
