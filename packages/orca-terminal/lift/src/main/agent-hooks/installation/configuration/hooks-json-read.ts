// Fire shim at the boundary of: orca src/main/agent-hooks/installation/configuration/hooks-json-read.ts
// Mode: shim
// Modifications: parseHooksJsonText as Orca's; readHooksJson as Orca's: a plain JSON object, {} when the file is surely absent, null when unreadable or not an object; Orca's file observation and crash-backup recovery are not carried.
import { readFileSync } from 'node:fs'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'

export type HooksConfig = Record<string, unknown> & { theme?: unknown }

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function parseHooksJsonText(raw: string): HooksConfig | null {
  // JSON.parse rejects a decoded UTF-8 BOM.
  const content = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw
  try {
    const parsed = JSON.parse(content)
    return isPlainObject(parsed) ? parsed : null
  } catch {
    return null
  }
}

export function readHooksJson(configPath: string): HooksConfig | null {
  let raw: string
  try {
    raw = readFileSync(configPath, 'utf-8')
  } catch (error) {
    return isDefinitiveAbsence(error) ? {} : null
  }
  return parseHooksJsonText(raw)
}
