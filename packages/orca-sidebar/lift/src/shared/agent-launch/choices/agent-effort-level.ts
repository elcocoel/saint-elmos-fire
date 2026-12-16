// Lifted from: orca src/shared/agent-launch/choices/agent-effort-level.ts @ v1.4.310 (7c936cc5dd3f)
// Mode: verbatim
// Modifications: none
// Why a shape, not Claude's level list: a level a newer Claude adds must still round-trip into argv.
export const AGENT_EFFORT_LEVEL = /^[a-z][a-z0-9-]{0,31}$/

export function readAgentEffortLevel(value: unknown): string | undefined {
  return typeof value === 'string' && AGENT_EFFORT_LEVEL.test(value) ? value : undefined
}
