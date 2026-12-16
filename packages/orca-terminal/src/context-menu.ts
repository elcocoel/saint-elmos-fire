// The terminal's context menu as Orca 1.4.309 builds it (terminal-pane/context-menu/TerminalContextMenu.tsx, carried in
// lift/ as an asset; its props come from controller/TerminalPaneSurface.tsx): the same items, words, order, separators
// and conditions. Orca's file is React and its UI kit, so it is not run; the gate (tests/lift-runs.test.ts) reads its
// t(...) words in order and compares them with this list. Fire draws the list with its own menu.
import { translate as t } from '@/i18n/i18n'
import { canCloseTerminalPane, terminalPaneCloseLabel } from '@/components/terminal-pane/layout/close/terminal-pane-close-affordance'

export type TerminalMenuItemId =
  | 'copy' | 'addToChat' | 'selectAll' | 'paste' | 'quickCommands' | 'handOff' | 'fork' | 'copyContext'
  | 'toggleChat' | 'resumeInChat' | 'splitRight' | 'splitDown' | 'equalize' | 'expand' | 'setTitle'
  | 'clearPaneTitle' | 'copySessionId' | 'copyOrcaSessionId' | 'copyTerminalId' | 'copyPaneId' | 'closePane'
  | 'clearScreen' | 'resetTerminal'

export type TerminalMenuItem = { id: TerminalMenuItemId; label: string; separatorBefore?: boolean; destructive?: boolean }

/** What Orca's TerminalPaneSurface hands its menu, for the pane the menu opened on. */
export type TerminalMenuFacts = {
  paneCount: number
  /** The tab's expanded pane, if any (expandedPaneId !== null). */
  anyPaneExpanded: boolean
  /** The menu's own pane is the expanded one. */
  menuPaneExpanded: boolean
  showSplitButton: boolean
  isTabPinned: boolean
  /** A selection to quote (terminalPaneMenuAddToChat answers non-null). */
  hasSelection: boolean
  canContinueInNewSession: boolean
  canToggleNativeChat: boolean
  isNativeChatView: boolean
  canResumeInNewNativeChat: boolean
  hasCustomPaneTitle: boolean
  canCopyAgentSessionId: boolean
  canCopyOrcaSessionId: boolean
}

export function terminalContextMenuItems(facts: TerminalMenuFacts): TerminalMenuItem[] {
  const items: TerminalMenuItem[] = []
  const add = (id: TerminalMenuItemId, label: string, extra?: Partial<TerminalMenuItem>) => items.push({ id, label, ...extra })
  add('copy', t('auto.components.terminal.pane.TerminalContextMenu.f3eeb1de13', 'Copy'))
  // Orca shows Add to chat disabled with no selection (its submenu otherwise); the id is the same row.
  add('addToChat', t('components.native-chat.addSelectionToChat', 'Add to chat'))
  add('selectAll', t('auto.components.terminal.pane.TerminalContextMenu.selectAll', 'Select All'))
  add('paste', t('auto.components.terminal.pane.TerminalContextMenu.0a917b591a', 'Paste'))
  add('quickCommands', t('auto.components.terminal.pane.TerminalContextMenu.ec85df5914', 'Quick Commands'))
  if (facts.canContinueInNewSession) add('handOff', t('components.agentSessionContinuation.handOffToAnotherAgent', 'Hand off to agent'))
  add('fork', t('auto.components.terminal.pane.TerminalContextMenu.8a7ddb8b8a', 'Fork Agent Session…'))
  add('copyContext', t('auto.components.terminal.pane.TerminalContextMenu.cff67afad1', 'Copy Context'))
  if (facts.canToggleNativeChat) {
    add('toggleChat', facts.isNativeChatView
      ? t('components.tab.bar.SortableTabContextMenu.switchToTerminalView', 'Continue in terminal')
      : t('components.tab.bar.SortableTabContextMenu.switchToChatView', 'Continue in chat'))
  } else if (facts.canResumeInNewNativeChat) {
    add('resumeInChat', t('components.tab.bar.SortableTabContextMenu.switchToChatView', 'Continue in chat'))
  }
  add('splitRight', t('auto.components.terminal.pane.TerminalContextMenu.20e565d865', 'Split Terminal Right'), { separatorBefore: true })
  add('splitDown', t('auto.components.terminal.pane.TerminalContextMenu.98bccf4fa2', 'Split Terminal Down'))
  if (facts.paneCount > 1 && !facts.anyPaneExpanded) {
    add('equalize', t('auto.components.terminal.pane.TerminalContextMenu.06c2b0f043', 'Equalize Pane Sizes'))
  }
  if (facts.paneCount > 1) {
    add('expand', facts.menuPaneExpanded
      ? t('auto.components.terminal.pane.TerminalContextMenu.df766809e0', 'Collapse Pane')
      : t('auto.components.terminal.pane.TerminalContextMenu.925f49f210', 'Expand Pane'))
  }
  add('setTitle', t('auto.components.terminal.pane.TerminalContextMenu.39809d152f', 'Set Title…'), { separatorBefore: true })
  if (facts.hasCustomPaneTitle) add('clearPaneTitle', t('auto.components.terminal.pane.TerminalContextMenu.clearPaneTitle', 'Clear Pane Title'))
  if (facts.canCopyAgentSessionId) add('copySessionId', t('components.terminalPane.TerminalContextMenu.copySessionId', 'Copy Session ID'))
  if (facts.canCopyOrcaSessionId) add('copyOrcaSessionId', t('components.terminalPane.TerminalContextMenu.copyOrcaSessionId', 'Copy Orca Session ID'))
  add('copyTerminalId', t('auto.components.terminal.pane.TerminalContextMenu.copyTerminalId', 'Copy Terminal ID'))
  add('copyPaneId', t('auto.components.terminal.pane.TerminalContextMenu.2cf85a6a55', 'Copy Pane ID'))
  if (canCloseTerminalPane({ paneCount: facts.paneCount, showSplitButton: facts.showSplitButton, isTabPinned: facts.isTabPinned })) {
    add('closePane', terminalPaneCloseLabel(facts.paneCount), { separatorBefore: true, destructive: true })
  }
  add('clearScreen', t('auto.components.terminal.pane.TerminalContextMenu.b4cdd9314e', 'Clear Screen'), { separatorBefore: true })
  add('resetTerminal', t('auto.components.terminal.pane.TerminalContextMenu.resetTerminal', 'Reset Terminal'))
  return items
}

/** The rows Fire's menu does not draw, each with why. None: every row of Orca's list is drawn (Add to chat, Hand off,
 *  Fork Agent Session… and Copy Orca Session ID run through src/agent-session-menu.ts). */
export const FIRE_TERMINAL_MENU_LEAVES_OUT: Partial<Record<TerminalMenuItemId, string>> = {}

/** The words Orca's copy actions toast (clipboard/terminal-pane-menu-copy-actions.ts, copy-agent-session-context.ts). */
export const TERMINAL_MENU_NOTICES = {
  paneIdCopied: t('auto.components.terminal.pane.use.terminal.pane.context.menu.a29b9faa01', 'Pane ID copied'),
  paneIdFailed: t('auto.components.terminal.pane.use.terminal.pane.context.menu.pane.id.copy.failed', 'Unable to copy pane ID'),
  terminalIdCopied: t('auto.components.terminal.pane.use.terminal.pane.context.menu.terminal.id.copied', 'Terminal ID copied'),
  terminalIdFailed: t('auto.components.terminal.pane.use.terminal.pane.context.menu.terminal.id.copy.failed', 'Unable to copy terminal ID'),
  contextCopied: t('auto.components.terminal.pane.terminal.agent.session.fork.373a3103e7', 'Context copied'),
  contextFailed: t('auto.components.terminal.pane.terminal.agent.session.fork.3fc568a49d', 'Failed to copy context.'),
  contextEmpty: t('auto.components.terminal.pane.terminal.agent.session.fork.f62b40e2c7', 'No terminal context to copy'),
  sessionIdCopied: t('components.terminalPane.TerminalContextMenu.copySessionIdSuccess', 'Session ID copied'),
  sessionIdFailed: t('components.terminalPane.TerminalContextMenu.copySessionIdError', 'Unable to copy session ID'),
  sessionIdMissing: t('components.terminalPane.TerminalContextMenu.copySessionIdUnavailable', 'No session ID to copy')
}
