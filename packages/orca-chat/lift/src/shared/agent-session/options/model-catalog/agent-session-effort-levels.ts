// Lifted from: orca src/shared/agent-session/options/model-catalog/agent-session-effort-levels.ts @ v1.4.309 (6c21a7f1b26f)
// Mode: verbatim
// Modifications: none
import type { AgentSessionModelOption } from './agent-session-model-option'
import { structuredModelEfforts } from './structured-agent-session-discovered-model'

/** Unknown metadata admits a scalar; an explicit empty menu admits none. */
export function agentSessionEffortLevels(
  model: AgentSessionModelOption | undefined
): ReadonlySet<string> | null {
  return !model || model.effortsKnown === false
    ? null
    : new Set(structuredModelEfforts(model).map((choice) => choice.value))
}
