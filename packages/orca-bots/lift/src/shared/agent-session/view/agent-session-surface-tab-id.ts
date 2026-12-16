// Lifted from: orca src/shared/agent-session/view/agent-session-surface-tab-id.ts @ v1.4.310 (7c936cc5dd3f)
// Mode: verbatim
// Modifications: none
import { isValidHostTerminalTabId } from '../../workspace-layout/terminal-surfaces/terminal-tab-id'

const MAX_SURFACE_TAB_ID_LENGTH = 512

/** Use the host tab ID prefix for pane keys; web-surface IDs would decode as another tab. */
export function isAgentSessionSurfaceTabId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= MAX_SURFACE_TAB_ID_LENGTH &&
    isValidHostTerminalTabId(value)
  )
}
