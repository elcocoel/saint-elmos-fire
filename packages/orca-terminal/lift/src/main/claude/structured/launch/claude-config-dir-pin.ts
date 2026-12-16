// Fire shim at the boundary of: orca src/main/claude/structured/launch/claude-config-dir-pin.ts
// Mode: shim
// Modifications: defaultClaudeConfigDir as Orca's: CLAUDE_CONFIG_DIR, trimmed, else ~/.claude; Orca's Windows-insensitive variable lookup and env pinning are not carried.
import { homedir } from 'node:os'
import { join } from 'node:path'

export function defaultClaudeConfigDir(env: NodeJS.ProcessEnv = process.env): string {
  return env.CLAUDE_CONFIG_DIR?.trim() || join(homedir(), '.claude')
}
