// Fire shim at the boundary of: orca src/main/agent-hooks/installation/configuration/hooks-json-write.ts
// Mode: shim
// Modifications: writeHooksJson as Orca's: two-space JSON and a newline, no write when unchanged, the file's mode kept, one .bak of the last version, replaced atomically; Orca's write-path redirection, edit guard and file observation are not carried.
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync, chmodSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'

export function writeHooksJson(configPath: string, config: Record<string, unknown>): void {
  const dir = dirname(configPath)
  mkdirSync(dir, { recursive: true })
  const tmpPath = join(dir, `.${Date.now()}-${randomUUID()}.tmp`)
  const serialized = `${JSON.stringify(config, null, 2)}\n`
  const existingMode = existsSync(configPath) ? statSync(configPath).mode & 0o777 : undefined
  let existing: string | null = null
  if (existsSync(configPath)) {
    try {
      existing = readFileSync(configPath, 'utf-8')
    } catch {
      // Retry through the write path after a failed read.
    }
  }
  if (existing === serialized) {
    return
  }
  try {
    writeFileSync(tmpPath, serialized, { encoding: 'utf-8', mode: existingMode, flag: 'wx' })
    if (existingMode !== undefined) chmodSync(tmpPath, existingMode)
    if (existsSync(configPath) && existing !== null && existing.trim() !== '') {
      copyFileSync(configPath, `${configPath}.bak`)
    }
    renameSync(tmpPath, configPath)
  } finally {
    if (existsSync(tmpPath)) {
      try {
        unlinkSync(tmpPath)
      } catch {
        // best effort
      }
    }
  }
}
