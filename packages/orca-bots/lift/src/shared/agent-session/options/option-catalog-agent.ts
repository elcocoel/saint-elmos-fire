// Lifted from: orca src/shared/agent-session/options/option-catalog-agent.ts @ v1.4.315 (6aa3a2aeef65)
// Mode: verbatim
// Modifications: none
/** Agent Teams runs Claude's binary, so it shares Claude's model and option catalogs. */
export function optionCatalogAgent<T extends string>(agent: T): T | 'claude' {
  return agent === 'claude-agent-teams' ? 'claude' : agent
}
