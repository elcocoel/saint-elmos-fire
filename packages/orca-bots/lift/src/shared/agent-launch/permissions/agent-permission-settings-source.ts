// Lifted from: orca src/shared/agent-launch/permissions/agent-permission-settings-source.ts @ v1.4.315 (6aa3a2aeef65)
// Mode: verbatim
// Modifications: none
import { formatAgentTypeLabel } from '../../agent-status/presentation/agent-type-label'

/** The product whose own settings an Own permission choice follows, named as that product names itself. */
export function agentPermissionSettingsSourceName(agent: string | null | undefined): string {
  return agent === 'claude' ? 'Claude Code' : formatAgentTypeLabel(agent)
}
