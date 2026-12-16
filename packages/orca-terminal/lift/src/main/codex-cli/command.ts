// Fire shim at the boundary of: orca src/main/codex-cli/command.ts
// Mode: shim
// Modifications: resolveClaudeCommand answers 'claude' (found on PATH); Orca's managed CLI and WSL resolution are not carried.
export function resolveClaudeCommand(): string {
  return 'claude'
}
