// Lifted from: orca src/renderer/src/components/terminal-pane/links/gestures/terminal-link-click-behavior.ts @ v1.4.309 (6c21a7f1b26f)
// Mode: verbatim
// Modifications: none
import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'

export type TerminalLinkClickBehavior = 'actions' | 'open' | 'none'

/** Resolves the new preference while keeping older profiles behaviorally identical. */
export function terminalLinkClickBehaviorFor(
  settings:
    | Pick<GlobalSettings, 'terminalLinkClickBehavior' | 'terminalLinkActionPopoverEnabled'>
    | null
    | undefined
): TerminalLinkClickBehavior {
  if (settings?.terminalLinkClickBehavior === 'open') {
    return 'open'
  }
  if (settings?.terminalLinkClickBehavior === 'none') {
    return 'none'
  }
  return settings?.terminalLinkActionPopoverEnabled === false ? 'none' : 'actions'
}
