// Fire shim at the boundary of: orca src/shared/settings/global-settings-types.ts
// Mode: shim
// Modifications: Orca's GlobalSettings type reaches 1,100 files of types; the carried code reads only the link and terminal keys named here, with Orca's own value types.
export type GlobalSettings = {
  openLinksInApp: boolean
  localhostWorktreeLabelsEnabled?: boolean
  openLinksInAppPreferencePrompted: boolean
  openLinksInAppModifierInverts?: boolean
  openLinksInAppInBackground?: boolean
  openLinksInAppPlacement?: 'split' | 'tab'
  terminalLinkActionPopoverEnabled?: boolean
  terminalLinkClickBehavior?: 'actions' | 'open' | 'none'
  terminalUrlMiddleClickBehavior?: 'open' | 'actions' | 'none'
  terminalJISYenToBackslash: boolean
  terminalMinimumContrastRatio?: number
  terminalCopyTrimsGutter: boolean
}
