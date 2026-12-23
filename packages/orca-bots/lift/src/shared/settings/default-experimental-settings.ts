// Lifted from: orca src/shared/settings/default-experimental-settings.ts @ v1.4.315 (6aa3a2aeef65)
// Mode: verbatim
// Modifications: none
import type { GlobalSettings } from './global-settings-types'

export const DEFAULT_EXPERIMENTAL_SETTINGS = {
  // Why: off keeps the cosmetic overlay unmounted for users who never opt in.
  experimentalPet: false,
  experimentalActivity: false,
  experimentalActivityDefaultedOffForAllUsers: true,
  experimentalAgentHibernation: false,
  experimentalSharedCodexServers: false,
  agentHibernationIdleMs: 30 * 60 * 1000,
  experimentalNewWorktreeCardStyle: true,
  experimentalWorktreeCardV2: true,
  // New profiles only; saved profiles without a choice keep both off (keepAppRailAndActivityCenterOffForExistingProfiles).
  experimentalAppRail: true,
  experimentalActivityCenter: true,
  experimentalEphemeralVms: false,
  experimentalBunAotRuntime: false,
  experimentalWslHosts: true,
  // Fresh profiles start past both one-shot WSL rollouts, so nothing in them reads as pre-rollout.
  experimentalWslHostsDefaultedOn: true,
  wslDriveLegacyGitRepoIds: [],
  experimentalOrchestrationPanel: false,
  experimentalSlackQuestionCards: false
} satisfies Partial<GlobalSettings>
