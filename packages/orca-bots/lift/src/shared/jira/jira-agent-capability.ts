// Lifted from: orca src/shared/jira/jira-agent-capability.ts @ v1.4.315 (6aa3a2aeef65)
// Mode: verbatim
// Modifications: none
// Verified single-site reads and atomic label changes must not be silently ignored by older hosts.
export const JIRA_AGENT_ACCESS_RUNTIME_CAPABILITY = 'jira.agent-access.v1' as const
