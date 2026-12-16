// Fire shim at the boundary of: orca src/main/agent-hooks/installation/configuration/hooks-json-write-async.ts
// Mode: shim
// Modifications: writeHooksJsonAsync writes through the carried writeHooksJson; Orca's per-path lock and guarded async publication are not carried.
import { writeHooksJson } from './hooks-json-write'

export async function writeHooksJsonAsync(configPath: string, config: Record<string, unknown>): Promise<void> {
  writeHooksJson(configPath, config)
}
