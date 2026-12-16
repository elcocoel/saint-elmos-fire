// Fire shim at the boundary of: orca src/renderer/src/lib/agent-session/launch/structured-agent-session-launch-label.ts
// Mode: shim
// Modifications: names an agent from Orca's shared agent names (agent-type-label.ts, the list Orca's desktop and phone share) instead of the desktop's agent catalog, whose icons and images Fire's page does not carry.
import type { AgentType } from '../../../../../shared/agent-status/contracts/agent-status-types'
import { formatAgentTypeLabel } from '../../../../../shared/agent-status/presentation/agent-type-label'

export function structuredAgentLabel(agent: AgentType): string {
  return formatAgentTypeLabel(agent, agent)
}
