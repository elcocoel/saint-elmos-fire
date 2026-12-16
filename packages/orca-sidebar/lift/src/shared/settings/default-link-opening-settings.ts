// Lifted from: orca src/shared/settings/default-link-opening-settings.ts @ v1.4.310 (7c936cc5dd3f)
// Mode: verbatim
// Modifications: none
import type { GlobalSettings } from './global-settings-types'

export const DEFAULT_LINK_OPENING_SETTINGS = {
  openLinksInApp: false,
  localhostWorktreeLabelsEnabled: false,
  openLinksInAppPreferencePrompted: false,
  openLinksInAppModifierInverts: false,
  openLinksInAppInBackground: false,
  openLinksInAppPlacement: 'split',
  terminalLinkActionPopoverEnabled: true,
  terminalLinkClickBehavior: 'actions',
  terminalUrlMiddleClickBehavior: 'open'
} satisfies Partial<GlobalSettings>
