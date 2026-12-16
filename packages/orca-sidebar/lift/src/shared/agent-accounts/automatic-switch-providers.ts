// Lifted from: orca src/shared/agent-accounts/automatic-switch-providers.ts @ v1.4.310 (7c936cc5dd3f)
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
