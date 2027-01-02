// Fire's bridge to Orca's terminal code (lift/, Orca 1.4.309 byte for byte). Fire's terminal (packages/side-pane's
// TerminalEmulator) calls these; each one is Orca's function, or the few lines of Orca's that sit inside a file the lift
// can't carry (they read Orca's store or React), named beside them. Bundled into src/generated/terminal.js
// (tools/bundle.mjs), which the page imports.
import { stripTerminalSelectionGutter } from '../lift/src/shared/terminal/output/terminal-selection-gutter'
import { extractTerminalHttpLinks } from '../lift/src/shared/terminal/links/terminal-http-url-extraction'
import { extractTerminalFileLinks, resolveTerminalFileLink, isPathInsideWorktree, toWorktreeRelativePath } from '../lift/src/shared/terminal/links/terminal-links'
import {
  isTerminalLinkActionActivation,
  isTerminalLinkActivation,
  isTerminalLinkDirectActivation,
  isTerminalMiddleClickActivation,
  isTerminalOwnedLinkGesture
} from '@/components/terminal-pane/links/gestures/terminal-link-activation'
import { terminalLinkClickBehaviorFor, type TerminalLinkClickBehavior } from '@/components/terminal-pane/links/gestures/terminal-link-click-behavior'
import { installTerminalLinkPointerGesture } from '@/components/terminal-pane/links/gestures/terminal-link-pointer-gesture'
import { requestTerminalLinkAction, type TerminalLinkActionRequest } from '@/components/terminal-pane/links/terminal-link-action-request'
import { getTerminalFileOpenHint, isMacPlatform } from '@/components/terminal-pane/links/terminal-link-open-hints'
import { resolveTerminalJisYenInput } from '@/components/terminal-pane/input/keyboard/terminal-jis-yen-input'
import { canCloseTerminalPane, terminalPaneCloseLabel } from '@/components/terminal-pane/layout/close/terminal-pane-close-affordance'
import { resolveTerminalMinimumContrastRatio, DARK_BG_MIN_CONTRAST, LIGHT_BG_MIN_CONTRAST } from '../lift/src/shared/terminal-themes/terminal-contrast-correction'
import { DEFAULT_LINK_OPENING_SETTINGS } from '../lift/src/shared/settings/default-link-opening-settings'
import { normalizeTerminalMinimumContrastRatio, MIN_TERMINAL_CONTRAST_RATIO, MAX_TERMINAL_CONTRAST_RATIO } from '../lift/src/shared/terminal-themes/terminal-minimum-contrast-settings'
import { buildHttpLinkActions, type HttpLinkActionDestinations } from '@/lib/browser/navigation/http-link-destinations'
import { translate } from '@/i18n/i18n'
import type { TerminalLinkActionContext } from '@/components/terminal-pane/links/terminal-link-action-request'
import { readTerminalContextText } from '@/lib/agent-session/context/terminal-context-text'
import { buildBoundedSessionTranscript } from '../lift/src/shared/agent-session/conversation-context/agent-session-fork-context'
import type { ITheme } from '@xterm/xterm'
import { claudeCodeThemeFromTerminal } from '../lift/src/main/claude/theme-sync/claude-code-theme'
export { terminalContextMenuItems, FIRE_TERMINAL_MENU_LEAVES_OUT, TERMINAL_MENU_NOTICES } from './context-menu'
export {
  terminalAddToChatQuote, addToChatQuoteText, appendNativeChatQuote, addToChatTimeAgo, ADD_TO_CHAT_WORDS, forkAgentOf,
  terminalForkPrompt, forkWorkspaceNames, FORK_WORDS, canContinueAgentSessionInNewSession, isContinuationAgentAllowed,
  HAND_OFF_WORDS, ORCA_SESSION_ID_WORDS, isTuiAgent
} from './agent-session-menu'
export type { TerminalMenuItem, TerminalMenuItemId, TerminalMenuFacts } from './context-menu'

export {
  stripTerminalSelectionGutter,
  extractTerminalHttpLinks,
  extractTerminalFileLinks,
  resolveTerminalFileLink,
  isPathInsideWorktree,
  toWorktreeRelativePath,
  isTerminalLinkActionActivation,
  isTerminalLinkActivation,
  isTerminalLinkDirectActivation,
  isTerminalMiddleClickActivation,
  isTerminalOwnedLinkGesture,
  terminalLinkClickBehaviorFor,
  installTerminalLinkPointerGesture,
  requestTerminalLinkAction,
  getTerminalFileOpenHint,
  isMacPlatform,
  resolveTerminalJisYenInput,
  canCloseTerminalPane,
  terminalPaneCloseLabel,
  resolveTerminalMinimumContrastRatio,
  DARK_BG_MIN_CONTRAST,
  LIGHT_BG_MIN_CONTRAST,
  DEFAULT_LINK_OPENING_SETTINGS,
  normalizeTerminalMinimumContrastRatio,
  MIN_TERMINAL_CONTRAST_RATIO,
  MAX_TERMINAL_CONTRAST_RATIO,
  buildHttpLinkActions
}
export type { TerminalLinkClickBehavior, TerminalLinkActionRequest, TerminalLinkActionContext }

/** What every terminal clipboard path writes: Orca's readTerminalClipboardSelection
 *  (terminal-pane/clipboard/terminal-clipboard-selection-text.ts), whose setting comes from Orca's store there and from
 *  settings.get's terminalCopyTrimsGutter here. Missing (an older Orca) trims, as Orca's does. */
export function terminalClipboardSelection(selection: string, trimsGutter: boolean | undefined): string {
  if (trimsGutter === false) return selection
  return stripTerminalSelectionGutter(selection)
}

/** One link Fire's terminal found under the pointer: an http(s) URL, or a file path with its line and column. */
export type TerminalFoundLink =
  | { kind: 'url'; text: string; start: number; end: number; url: string }
  | { kind: 'file'; text: string; start: number; end: number; path: string; line: number | null; column: number | null }

/** The links in one logical line of output, as Orca's link providers find them (its http extraction, then its file
 *  link extraction outside the URLs). Columns are the line's string offsets. */
export function terminalLinksInLine(lineText: string): TerminalFoundLink[] {
  const urls = extractTerminalHttpLinks(lineText).map(link => ({
    kind: 'url' as const, text: lineText.slice(link.startIndex, link.endIndex), start: link.startIndex, end: link.endIndex, url: link.url
  }))
  const inside = (start: number, end: number) => urls.some(url => start < url.end && end > url.start)
  const files = extractTerminalFileLinks(lineText)
    .filter(link => !inside(link.startIndex, link.endIndex))
    .map(link => ({
      kind: 'file' as const, text: link.displayText, start: link.startIndex, end: link.endIndex,
      path: link.pathText, line: link.line, column: link.column
    }))
  return [...urls, ...files].sort((a, b) => a.start - b.start)
}

/** Where Fire opens a URL: the system browser, and its own beside it where the terminal's pane has one (`fire` below), as
 *  Orca's httpLinkActionDestinationsFor answers { primary: 'system', alternate: 'orca' } for a local terminal. */
const destinationsOf = (own: unknown): HttpLinkActionDestinations => (own ? { primary: 'system', alternate: 'orca' } : { primary: 'system' })

/** What Fire does with a link the pointer activated, as Orca's handlers do (terminal-url-link-hit-testing's
 *  handleTerminalHttpLink for URLs, terminal-link-handlers' file handler for paths): Cmd/Ctrl-click opens it directly;
 *  a plain click (and, for a URL, a middle click) asks Orca's requestTerminalLinkAction, which opens it, shows the
 *  actions, or leaves the click to the terminal, by the click behaviour settings. True when the link took the click. */
export function activateTerminalLink(
  event: MouseEvent | undefined,
  link: TerminalFoundLink,
  context: TerminalLinkActionContext | null | undefined,
  open: { url: (url: string) => void; file: (path: string, line: number | null, column: number | null) => void;
    /** Fire's own browser, beside the chat of the terminal's pane. ⇧ with Cmd/Ctrl-click opens it: in Orca by a setting. */
    fire?: { label: string; open: (url: string) => void } | null }
): boolean {
  if (link.kind === 'url') {
    const own = open.fire
    if (isTerminalLinkDirectActivation(event)) {
      if (own && event?.shiftKey) own.open(link.url)
      else open.url(link.url)
      return true
    }
    const actions = buildHttpLinkActions(destinationsOf(own), (where) => (where === 'orca' && own ? own.open(link.url) : open.url(link.url)))
    return requestTerminalLinkAction(event, context, {
      destination: link.url,
      kind: 'url',
      ...actions,
      ...(own && actions.alternate ? { alternate: { ...actions.alternate, label: own.label } } : {})
    })
  }
  if (isTerminalLinkDirectActivation(event)) {
    open.file(link.path, link.line, link.column)
    return true
  }
  // A middle click belongs to URLs only (Orca's "Middle click: … on a detected terminal URL").
  if (isTerminalMiddleClickActivation(event)) return false
  const folder = /[/\\]$/.test(link.path)
  return requestTerminalLinkAction(event, context, {
    destination: link.path,
    kind: 'file',
    primary: {
      label: folder
        ? translate('auto.components.terminal.pane.TerminalLinkActionPopover.openFolder', 'Open folder')
        : translate('auto.components.terminal.pane.TerminalLinkActionPopover.openFile', 'Open file'),
      run: () => open.file(link.path, link.line, link.column)
    }
  })
}

/** The words of Orca's link popover that sit in its React file (components/link-actions/LinkActionPopover.tsx). */
export const TERMINAL_LINK_POPOVER_WORDS = {
  copyLink: translate('auto.components.terminal.pane.TerminalLinkActionPopover.copyLink', 'Copy link'),
  copyFilePath: translate('auto.components.terminal.pane.TerminalLinkActionPopover.copyFilePath', 'Copy file path'),
  copied: translate('auto.components.terminal.pane.TerminalLinkActionPopover.copied', 'Copied'),
  settings: translate('auto.components.terminal.pane.TerminalLinkActionPopover.terminalLinkSettings', 'Terminal link settings')
}

/** Copy Context (Orca's terminal-agent-session-context-copy.ts): the terminal's text, bounded as Orca bounds a session
 *  transcript; null when there is nothing to copy. */
export function terminalContextTranscript(terminal: Parameters<typeof readTerminalContextText>[0]): string | null {
  return buildBoundedSessionTranscript(readTerminalContextText(terminal))
}

/** The terminal's text as Orca's readTerminalContextText reads it, for Fork Agent Session… and Hand off, which bound it
 *  themselves (buildAgentSessionForkPrompt, buildAgentSessionContinuationPrompt). */
export function terminalContextText(terminal: Parameters<typeof readTerminalContextText>[0]): string {
  return readTerminalContextText(terminal)
}

/** Claude Code's theme from the terminal palette Fire paints: Orca's claudeCodeThemeFromTerminal, named Fire's. */
export type ClaudeCodeTheme = { name: string; base: string; overrides: Record<string, string> }
export function claudeCodeTheme(palette: ITheme | null): ClaudeCodeTheme | null {
  const theme = claudeCodeThemeFromTerminal(palette)
  return theme && { ...theme, name: 'Fire' }
}

/** What one pass asks for (Orca's syncTarget in claude-code-theme-sync-schedule.ts): null while on but the palette has
 *  no readable colours, so Claude Code is left as it is. */
export type ClaudeCodeThemeSyncTarget = { enabled: true; theme: ClaudeCodeTheme } | { enabled: false; terminalBase: string }
export function claudeCodeThemeSyncTarget(enabled: boolean, palette: ITheme | null): ClaudeCodeThemeSyncTarget | null {
  const theme = claudeCodeTheme(palette)
  if (!enabled) return { enabled: false, terminalBase: theme?.base ?? 'dark' }
  return theme ? { enabled: true, theme } : null
}

// Manage sessions (Settings › Terminal), as Orca's desktop section: its rows come from terminal.list (Orca's RPC does
// not serve the daemon's own session list), each named and stated by Orca's manage-sessions-format.
import { formatState, formatWorkspace } from '../lift/src/renderer/src/components/settings/terminal/session-management/manage-sessions-format'
import { terminalLimitInputMaximum as orcaTerminalLimitInputMaximum } from '../lift/src/shared/terminal/runtime-policy/terminal-limit-policy'

/** One terminal as terminal.list answers it (the fields Manage sessions reads). */
export type ListedTerminal = { handle: string; ptyId?: string | null; worktreeId: string; connected?: boolean; orphaned?: boolean }
export type ManageSessionRow = { sessionId: string; handle: string; worktreeId: string; workspace: string; state: string; alive: boolean }

export function manageSessionRows(terminals: readonly ListedTerminal[]): ManageSessionRow[] {
  return terminals.map((terminal) => {
    const alive = terminal.connected !== false
    const session = {
      sessionId: terminal.ptyId || `${terminal.worktreeId}@@${terminal.handle}`,
      state: alive ? 'running' as const : 'exited' as const,
      shellState: alive ? 'ready' as const : 'unsupported' as const,
      isAlive: alive, pid: null, cwd: null, cols: 0, rows: 0, createdAt: 0, protocolVersion: 0,
    }
    return { sessionId: session.sessionId, handle: terminal.handle, worktreeId: terminal.worktreeId,
      workspace: formatWorkspace(session), state: formatState(session), alive }
  })
}

/** The limit field's top (Orca's terminalLimitInputMaximum). */
export function terminalLimitInputMaximum(systemPtyLimit: number | null): number {
  return orcaTerminalLimitInputMaximum(systemPtyLimit)
}

/** What a typed limit commits as, as Orca's TerminalLimitField: null keeps the saved value. */
export function terminalLimitDraftValue(draft: string, maximum: number): number | null {
  if (draft === '' || !Number.isFinite(Number(draft))) return null
  return Math.max(1, Math.min(maximum, Math.trunc(Number(draft))))
}
