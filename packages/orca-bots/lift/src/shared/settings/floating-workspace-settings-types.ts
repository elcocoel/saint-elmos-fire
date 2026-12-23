// Lifted from: orca src/shared/settings/floating-workspace-settings-types.ts @ v1.4.315 (6aa3a2aeef65)
// Mode: verbatim
// Modifications: none
/** Main-owned Floating Workspace rollout state; only the profile loader writes these. */
export type FloatingWorkspaceRolloutSettings = {
  /** One-shot migration flag for the floating-workspace default-on rollout; after migration an explicit off sticks. */
  floatingTerminalDefaultedForAllUsers?: boolean
  /** Frozen at first load: existing profiles keep Floating Workspace in Settings; new ones never see it. */
  floatingWorkspaceInSettings?: boolean
}
