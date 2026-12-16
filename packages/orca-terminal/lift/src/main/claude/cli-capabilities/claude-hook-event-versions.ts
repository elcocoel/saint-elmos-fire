// Fire shim at the boundary of: orca src/main/claude/cli-capabilities/claude-hook-event-versions.ts
// Mode: shim
// Modifications: claudeLoadsCustomThemes with Orca's first version (2.1.119) and comparison; probeRecentClaudeCliVersion answers the version a caller sets (the gate's runs never start Claude Code).
const CLAUDE_CUSTOM_THEME_FIRST_VERSION = '2.1.119'

let probed: string | null = null

/** The gate sets what the probe answers; Fire's engine probes Claude Code itself. */
export function setProbedClaudeCliVersion(version: string | null): void {
  probed = version
}

export async function probeRecentClaudeCliVersion(_executablePath: string): Promise<string | null> {
  return probed
}

function parts(version: string): number[] | null {
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(version.trim())
  return match ? match.slice(1).map(Number) : null
}

export function claudeLoadsCustomThemes(version: string | null | undefined): boolean {
  const have = version ? parts(version) : null
  const need = parts(CLAUDE_CUSTOM_THEME_FIRST_VERSION)!
  if (!have) return false
  for (let i = 0; i < 3; i += 1) if (have[i] !== need[i]) return have[i]! > need[i]!
  return true
}
