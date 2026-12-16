// Lifted from: orca src/shared/agent-accounts/claude/claude-account-switch-settings.ts @ v1.4.309 (6c21a7f1b26f)
// Mode: verbatim
// Modifications: none
export type ClaudeAccountSwitchRunningSessions = 'ask' | 'restart' | 'keep'

export type ClaudeAccountSwitchSettings = {
  /** Absent means 'ask'. */
  claudeAccountSwitchRunningSessions?: ClaudeAccountSwitchRunningSessions
}
