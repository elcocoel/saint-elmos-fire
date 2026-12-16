// Fire shim at the boundary of: orca src/main/claude-accounts/profiles/routing/claude-profile-installed-router.ts
// Mode: shim
// Modifications: No router and no observed folders: both are installed only in Orca's desktop process.
export function getClaudeProfileRouter(): { userConfigDir(): string | undefined } | undefined {
  return undefined
}

export function getClaudeObservedConfigDirs(): { list(): string[] } | undefined {
  return undefined
}
