// The terminal menu's agent-session rows as Orca 1.4.309 builds them: Add to chat, Fork Agent Session…, Hand off to
// agent and Copy Orca Session ID. The quote, the fork prompt and the fork's names are Orca's own functions (lift/); the
// few lines that sit in files the lift can't carry (they read Orca's store, toasts or React) are copied here, each
// naming its file. Their words are Orca's; the gate (tests/lift-runs.test.ts) reads them from Orca's files.
import { translate as t } from '@/i18n/i18n'
import { fencedCode } from '@/components/editor/contextual-copy/selection-copy'
import {
  appendNativeChatQuote,
  formatNativeChatQuote
} from '../lift/src/shared/native-chat/input/quotes/native-chat-quote-selection'
import {
  hiddenCharacterRemovalNotice,
  stripHiddenPromptCharacters
} from '../lift/src/shared/text/prompt-hidden-characters'
import { buildAgentSessionForkPrompt } from '../lift/src/shared/agent-session/conversation-context/agent-session-fork-context'
import { slugifyForWorkspaceName } from '../lift/src/shared/workspace/naming/workspace-name'
import { sliceAtCodeUnitLimit } from '../lift/src/shared/text/surrogate-safe-text-slice'
import { isTuiAgent, TUI_AGENT_CONFIG } from '../lift/src/shared/agent-launch/catalog/tui-agent-config'

export { appendNativeChatQuote, isTuiAgent }

/** terminal-pane/clipboard/terminal-pane-menu-copy-actions.ts terminalPaneMenuAddToChat: the selection quoted under the
 *  terminal tab's title; null when nothing is selected (Orca then shows the row disabled). */
export function terminalAddToChatQuote(selection: string, tabTitle: string | null | undefined): string | null {
  const text = selection.replace(/\s+$/, '')
  if (!text.trim()) return null
  const title = tabTitle || 'Terminal'
  return formatNativeChatQuote(`${title}\n${fencedCode(text)}`)
}

/** native-chat/selection-quotes/AddToChatMenu.tsx AddToChatTargets: stripped once for every target, and the menu says
 *  what went. */
export function addToChatQuoteText(quote: string): { text: string; notice: string | null } {
  const { text, removed } = stripHiddenPromptCharacters(quote)
  return { text, notice: removed ? hiddenCharacterRemovalNotice(removed, t) : null }
}

/** Orca's Add to chat target list (editor/review-note-delivery/ReviewNotesSendMenuContent.tsx). */
export const ADD_TO_CHAT_WORDS = {
  label: t('components.native-chat.addSelectionToChat', 'Add to chat'),
  newAgent: t('auto.components.editor.ReviewNotesSendMenuContent.a49800405b', 'New agent'),
  terminalGone: t('auto.components.editor.ReviewNotesSendMenu.terminalGone', 'Terminal is no longer available'),
  chatGone: t('auto.components.editor.ReviewNotesSendMenu.chatGone', 'Chat is no longer open'),
  justNow: t('auto.components.editor.ReviewNotesSendMenu.justNow', 'just now')
}

/** ReviewNotesSendMenuContent.tsx formatTimeAgo. */
export function addToChatTimeAgo(ts: number, now: number): string {
  const delta = now - ts
  if (delta < 60_000) return ADD_TO_CHAT_WORDS.justNow
  const minutes = Math.floor(delta / 60_000)
  if (minutes < 60) return t('auto.components.editor.ReviewNotesSendMenu.minutesAgo', '{{minutes}}m ago', { minutes })
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return t('auto.components.editor.ReviewNotesSendMenu.hoursAgo', '{{hours}}h ago', { hours })
  return t('auto.components.editor.ReviewNotesSendMenu.daysAgo', '{{days}}d ago', { days: Math.floor(hours / 24) })
}

/** terminal-pane/session-fork/terminal-agent-session-fork.ts resolveTuiAgent. */
export function forkAgentOf(paneAgent: unknown, tabAgent: unknown): string | null {
  return isTuiAgent(paneAgent) ? paneAgent : isTuiAgent(tabAgent) ? tabAgent : null
}

/** terminal-agent-session-fork.ts prepareAgentSessionForkFromPane: Orca's fork prompt from the pane's captured text. */
export function terminalForkPrompt(capturedText: string, paneKey: string, agent: string | null): string | null {
  return buildAgentSessionForkPrompt({ capturedText, sourceLabel: paneKey, agentLabel: agent as never })
}

/** terminal-agent-session-fork.ts buildForkWorkspaceName and the display name startAgentSessionFork gives it. */
export function forkWorkspaceNames(sourceDisplayName: string | null | undefined, sourceBranch: string) {
  const name = slugifyForWorkspaceName(`${sourceDisplayName || sourceBranch}-fork`) || 'session-fork'
  const template = (value: string) =>
    t('auto.components.terminal.pane.terminal.agent.session.fork.displayName', 'Fork of {{name}}', { name: value })
  const displayName = template(sliceAtCodeUnitLimit(sourceDisplayName || name, Math.max(1, 120 - template('').length)))
  return { name, displayName }
}

/** TerminalAgentSessionForkDialog.tsx and terminal-agent-session-fork.ts's toasts. */
export const FORK_WORDS = {
  title: t('auto.components.terminal.pane.TerminalAgentSessionForkDialog.64e292e8e3', 'Fork Agent Session'),
  description: t('auto.components.terminal.pane.TerminalAgentSessionForkDialog.619b5a35d2',
    'Create a top-level workspace fork and start a fresh agent tab with captured context.'),
  topLevel: t('auto.components.terminal.pane.TerminalAgentSessionForkDialog.620461df22', 'Top-level fork'),
  topLevelBody: t('auto.components.terminal.pane.TerminalAgentSessionForkDialog.0c8a8629b1',
    'The fork appears as its own workspace, not as a nested child. The new agent receives a bounded transcript as an editable draft.'),
  copyContext: t('auto.components.terminal.pane.TerminalAgentSessionForkDialog.17fc841e59', 'Copy context'),
  creating: t('auto.components.terminal.pane.TerminalAgentSessionForkDialog.2b10412cfc', 'Creating...'),
  createFork: t('auto.components.terminal.pane.TerminalAgentSessionForkDialog.9d25de2920', 'Create fork'),
  contextCopied: t('auto.components.terminal.pane.terminal.agent.session.fork.c00421d320',
    'Fork context copied. Launch an agent and paste it to start the fork.'),
  copyFailed: t('auto.components.terminal.pane.terminal.agent.session.fork.2317900211', 'Failed to copy fork context.'),
  noContext: t('auto.components.terminal.pane.terminal.agent.session.fork.046e8d853c', 'No terminal context to fork'),
  noSource: t('auto.components.terminal.pane.terminal.agent.session.fork.f867385bb5', 'Could not find the source workspace for this fork.'),
  notGit: t('auto.components.terminal.pane.terminal.agent.session.fork.38e41edc6e', 'This workspace cannot be forked into a git worktree.'),
  createFailed: t('auto.components.terminal.pane.terminal.agent.session.fork.fd3d12a1e1', 'Failed to create fork workspace.'),
  opened: t('auto.components.terminal.pane.terminal.agent.session.fork.88e34d00eb', 'Top-level session fork opened in a new workspace')
}

/** session-continuation/terminal-agent-session-continuation.ts canContinueAgentSessionInNewSession. */
export function canContinueAgentSessionInNewSession(sourceAgent: unknown): boolean {
  return isTuiAgent(sourceAgent)
}

/** agent-session-continuation-selection.ts isContinuationAgentAllowed: launch modes of one CLI share its usage limit. */
export function isContinuationAgentAllowed(agent: string, sourceAgent: string | null | undefined, avoidSourceAgent = false) {
  if (!avoidSourceAgent || !sourceAgent || !isTuiAgent(agent) || !isTuiAgent(sourceAgent)) return true
  return TUI_AGENT_CONFIG[agent].expectedProcess !== TUI_AGENT_CONFIG[sourceAgent].expectedProcess
}

/** The hand-off's words for a terminal (terminal-agent-session-continuation.ts). */
export const HAND_OFF_WORDS = {
  noContext: t('components.agentSessionContinuation.noContext', 'No session context is available to continue in a new session.')
}

/** TerminalContextMenu.tsx's Copy Orca Session ID row (NativeChatCopyOrcaSessionIdMenuItem's copy). */
export const ORCA_SESSION_ID_WORDS = {
  label: t('components.terminalPane.TerminalContextMenu.copyOrcaSessionId', 'Copy Orca Session ID'),
  tooltip: t('components.terminalPane.TerminalContextMenu.orcaSessionIdTooltip',
    "Orca's ID for this agent, separate from the agent CLI's own session ID. Agents use it to refer to each other through Orca."),
  copied: t('components.terminalPane.TerminalContextMenu.orcaSessionIdCopied', 'Orca session ID copied'),
  failed: t('components.terminalPane.TerminalContextMenu.orcaSessionIdCopyFailed', 'Unable to copy Orca session ID')
}
