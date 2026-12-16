// Fire shim at the boundary of: orca src/main/claude-accounts/profiles/claude-profile-homes.ts
// Mode: shim
// Modifications: No account homes: they live in Orca's own data folder, which Fire never reads.
export async function listClaudeProfileHomesAsync(_dataRoot: string): Promise<string[]> {
  return []
}
