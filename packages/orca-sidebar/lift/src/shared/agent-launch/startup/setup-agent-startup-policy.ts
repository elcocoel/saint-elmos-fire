// Lifted from: orca src/shared/agent-launch/startup/setup-agent-startup-policy.ts @ v1.4.310 (7c936cc5dd3f)
// Mode: verbatim
// Modifications: none
import type { SetupAgentStartupPolicy } from '../../workspace-setup/orca-yaml-hook-types'

// Existing repos launch setup/agents in parallel unless user/project config requires sequencing.
export const DEFAULT_SETUP_AGENT_STARTUP_POLICY: SetupAgentStartupPolicy = 'start-immediately'

export function shouldWaitForSetupBeforeAgentStartup(
  ...policies: (SetupAgentStartupPolicy | undefined)[]
): boolean {
  return policies.includes('wait-for-setup')
}
