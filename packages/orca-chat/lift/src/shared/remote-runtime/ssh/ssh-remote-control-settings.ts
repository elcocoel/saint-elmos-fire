// Lifted from: orca src/shared/remote-runtime/ssh/ssh-remote-control-settings.ts @ v1.4.309 (6c21a7f1b26f)
// Mode: verbatim
// Modifications: none
/** Global settings for SSH hosts controlling this desktop. */
export type SshRemoteControlSettings = {
  /** One-shot guard: hosts saved before the remote CLI control default flip were pinned off. */
  sshRemoteCliControlExistingHostsMigrated?: boolean
  /** SSH hosts already told, once, that they are controlling a desktop browser tab. */
  desktopBrowserBridgeNoticedTargetIds?: string[]
}
