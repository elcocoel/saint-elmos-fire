// Lifted from: orca src/shared/agent-launch/choices/agent-choice-config-string.ts @ v1.4.315 (6aa3a2aeef65)
// Mode: verbatim
// Modifications: none
import { parse as parseToml } from 'smol-toml'

/** CLI config values are TOML scalars, with invalid TOML falling back to a literal string. */
export function agentChoiceConfigString(value: string): string | undefined {
  try {
    const scalar = parseToml(`value=${value}`)
    return Object.keys(scalar).length === 1 && typeof scalar.value === 'string'
      ? scalar.value
      : undefined
  } catch {
    return value.trim().replace(/^["']+|["']+$/g, '')
  }
}
