// Lifted from: orca src/renderer/src/components/terminal-pane/links/gestures/terminal-link-activation.ts @ v1.4.309 (6c21a7f1b26f)
// Mode: verbatim
// Modifications: none
import { isMacPlatform } from '../terminal-link-open-hints'

export function isTerminalLinkActivation(
  event: Pick<MouseEvent, 'metaKey' | 'ctrlKey'> | undefined
): boolean {
  return isMacPlatform() ? Boolean(event?.metaKey) : Boolean(event?.ctrlKey)
}

type TerminalLinkMouseEvent = Pick<MouseEvent, 'ctrlKey' | 'metaKey'> &
  Partial<Pick<MouseEvent, 'altKey' | 'button' | 'shiftKey'>>

export function isTerminalLinkDirectActivation(event: TerminalLinkMouseEvent | undefined): boolean {
  return Boolean(
    event &&
    (event.button === undefined || event.button === 0) &&
    !event.altKey &&
    isTerminalLinkActivation(event)
  )
}

export function isTerminalLinkActionActivation(event: TerminalLinkMouseEvent | undefined): boolean {
  return Boolean(
    event &&
    (event.button === undefined || event.button === 0) &&
    !event.altKey &&
    !event.shiftKey &&
    !event.metaKey &&
    !event.ctrlKey
  )
}

export function isTerminalMiddleClickActivation(
  event: TerminalLinkMouseEvent | undefined
): boolean {
  return Boolean(
    event &&
    event.button === 1 &&
    !event.altKey &&
    !event.shiftKey &&
    !event.metaKey &&
    !event.ctrlKey
  )
}

export function isTerminalOwnedLinkGesture(event: TerminalLinkMouseEvent | undefined): boolean {
  return (
    isTerminalLinkDirectActivation(event) ||
    isTerminalLinkActionActivation(event) ||
    isTerminalMiddleClickActivation(event)
  )
}
