// Lifted from: orca src/shared/agent-accounts/automatic-switch-providers.ts @ v1.4.315 (6aa3a2aeef65)
// Mode: verbatim
// Modifications: none
/** Agents whose saved accounts automatic switching rotates through. */
export const AUTOMATIC_ACCOUNT_SWITCH_PROVIDERS = [
  'claude',
  'codex',
  'antigravity',
  'opencode',
  'devin'
] as const
export type AutomaticAccountSwitchProvider = (typeof AUTOMATIC_ACCOUNT_SWITCH_PROVIDERS)[number]
