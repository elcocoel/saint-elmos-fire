// Lifted from: orca src/shared/workspace-layout/terminal-surfaces/terminal-tab-id.ts @ v1.4.309 (6c21a7f1b26f)
// Mode: verbatim
// Modifications: none
import { isWebTerminalSurfaceTabId, toHostSessionTabId } from '../terminal-surface-id'

export function isValidTerminalTabId(value: string): boolean {
  return value.length > 0 && !value.includes(':')
}

export function isValidHostTerminalTabId(value: string): boolean {
  return isValidTerminalTabId(value) && !isWebTerminalSurfaceTabId(value)
}
export function isValidMirroredHostTerminalTabId(value: string): boolean {
  return isWebTerminalSurfaceTabId(value) && isValidHostTerminalTabId(toHostSessionTabId(value))
}
