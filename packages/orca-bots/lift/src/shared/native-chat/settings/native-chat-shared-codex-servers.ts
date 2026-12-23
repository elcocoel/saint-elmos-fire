// Lifted from: orca src/shared/native-chat/settings/native-chat-shared-codex-servers.ts @ v1.4.315 (6aa3a2aeef65)
// Mode: verbatim
// Modifications: none
export type SharedCodexServersSettings = {
  /** Experimental: Codex chats share a few capped app-servers instead of one each. */
  experimentalSharedCodexServers?: boolean
  experimentalSharedCodexServersUserSet?: true
}

export function resolveSharedCodexServersPreference(
  settings: SharedCodexServersSettings,
  rolloutDefault: boolean
): boolean {
  const enabled = settings.experimentalSharedCodexServers
  // Older profiles saved false even when the switch was never touched.
  if (
    enabled === true ||
    (enabled === false && settings.experimentalSharedCodexServersUserSet === true)
  ) {
    return enabled
  }
  return rolloutDefault
}
