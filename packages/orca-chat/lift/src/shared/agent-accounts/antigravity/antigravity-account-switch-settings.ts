// Lifted from: orca src/shared/agent-accounts/antigravity/antigravity-account-switch-settings.ts @ v1.4.309 (6c21a7f1b26f)
// Mode: verbatim
// Modifications: none
import type { ClaudeAccountSwitchRunningSessions } from '../claude/claude-account-switch-settings'

export type AntigravityAccountSwitchSettings = {
  /** What a switch of agy's login does with agy running in terminals; absent means 'ask'. */
  antigravityAccountSwitchRunningSessions?: ClaudeAccountSwitchRunningSessions
}
