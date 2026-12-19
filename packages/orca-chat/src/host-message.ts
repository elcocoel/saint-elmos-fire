// What Orca 1.4.309 says for each message it writes into a chat itself (host-written), read with Orca's own code from
// lift/. Fire draws each with a drawing it already has (packages/transcript/src/orca/shared/host-message-kind.ts picks
// which); this file only supplies Orca's words and facts, never a look.
// Ported glue, each with its Orca source:
//   src/shared/native-chat-message-sender-fields.ts :24-47 (which origin a user-role message carries, and its reader)
//   src/renderer/src/components/native-chat/messages/rows/NativeChatMessageRow.tsx :170-263 (which row each takes)
//   src/renderer/src/components/native-chat/automation-run/NativeChatAutomationRunRow.tsx :60-83 (a run's lead, name,
//     mark and instructions), NativeChatAutomationSavedRow.tsx :96, NativeChatWaitRow.tsx :94-106, :163-185, :202-209
//     (a wait's row and its ended card: the same WaitRow, label, name and status, both drawn)
//   src/renderer/src/components/NativeChatBotCreatedRow.tsx :28-40, :57-60 (bot created, took over)
//   src/renderer/src/components/native-chat/NativeChatConnectorAskerTag.tsx :28-36 (the asker tag's words)
//   src/shared/agent-session/view/structured-agent-session-item-blocks.ts :34-60 (Codex browser completion, Codex
//     heartbeat, Antigravity echoes and context prefixes)
//   src/shared/agent-session/view/structured-agent-session-projection.ts :99-101 (an idle compaction draws nothing)
//   src/shared/native-chat/transcript/native-chat-transcript-projection.ts :133-160 (foldAutomationRunCards: a wait's
//     row learns it ended, a Wait over card a run covers goes, a Couldn't start row a later run carries was sent again)
import { readAutomationRunMessage, automationRunInstructions, automationRunCoversWaitEnded, type AutomationRunMessage } from '../lift/src/shared/automations/automation-run-message'
import { automationRunLabel, sayAutomationRunEnglish } from '../lift/src/shared/automations/automation-run-row-words'
import { automationRunMark, type AutomationRowMark } from '../lift/src/shared/automations/automation-chat-row'
import { waitRowLabel, waitRowState, waitRowStatus, type WaitRowState } from '../lift/src/shared/automations/automation-chat-row'
import { botWaitTimeFormat } from '../lift/src/shared/bots/bot-row-line'
import type { WaitEnding } from '../lift/src/shared/automation-once'
import type { BotAutomationFacts } from '../lift/src/shared/bots/bot-automation-rows'
import { readTookOverNotice, tookOverLabel } from '../lift/src/shared/native-chat/took-over-notice'
import { readConnectorMessageAsker } from '../lift/src/shared/connector-message-asker'
import { connectorAskerTagView } from '../lift/src/shared/connectors/connector-message-asker-view'
import { connectorMessageShownText } from '../lift/src/shared/connector-asker-prompt'
import { botItemNoteLines } from '../lift/src/shared/bots/bot-item-note-lines'
import { BOT_TOOL_ADDED_CARD_COPY } from '../lift/src/shared/bots/bot-tool-added-card-view'
import { englishTranslate } from '../lift/src/shared/i18n/english-translate'
import { antigravityUserDisplayText } from '../lift/src/shared/agent-session/view/messages/antigravity-orca-context-prefix'
import { codexHeartbeatDisplayText } from '../lift/src/shared/agent-session/view/messages/codex-heartbeat-display-text'
import { antigravityAssistantEchoDisplayText } from '../lift/src/shared/agent-session/view/messages/antigravity-task-notice-echo-display-text'
import { codexBrowserCompletionTitle } from '../lift/src/shared/agent-session/journal/codex-browser-completion'
import type { AgentJournalRenderItem } from '../lift/src/shared/agent-session/journal/agent-session-journal-types'

/** Every origin Orca writes on a user-role message (AgentJournalBotMessageFields['origin']). */
export const HOST_MESSAGE_ORIGINS = ['connector', 'bot-created', 'card-answer', 'took-over', 'automation-run'] as const
/** Every card Orca writes into a transcript that is not a message (AgentJournalOrcaCardItem's kinds). */
export const ORCA_CARD_KINDS = ['agent-start', 'agent-handoff', 'automation-saved', 'tool-added', 'wait-ended', 'automation-run-not-started', 'bot-item-note'] as const

type Rec = Record<string, unknown>
const isRec = (value: unknown): value is Rec => typeof value === 'object' && value !== null && !Array.isArray(value)
const say = sayAutomationRunEnglish

/** One line of Orca's event row: its lead, the thing it names, what follows. */
export type HostEventLine = { lead: string; name: string; after: string }

/** What Orca draws for a host-written item, in Orca's words. */
export type HostMessageWords =
  /** An automation's run: "<Scheduled|Run now|Wait over|Slack…> · <name>", its instructions folded. */
  | { kind: 'automation-run'; lead: string; name: string; mark: AutomationRowMark; instructions: string }
  /** A message Orca delivered from a connector: who and where, and only their words. */
  | { kind: 'connector'; source: string; sender: string; label: string; text: string }
  /** Orca's own rows: an event line ("Created automation · Daily digest"), a divider, or nothing. */
  | { kind: 'event'; icon: 'automation' | 'wait' | 'failed' | 'tool' | 'item'; lines: HostEventLine[]; tone?: 'error' }
  | { kind: 'divider'; label: string; goal?: string }
  | { kind: 'hidden' }
  /** A row whose words Orca draws differently from its text (an Antigravity or Codex envelope). */
  | { kind: 'text'; text: string }
  /** A Codex browser completion: a system line with its title. */
  | { kind: 'line'; text: string }
  /** A user-role message with an origin this build cannot name: never the owner's. */
  | { kind: 'unknown-origin'; text: string }

/** What the chat's other items tell one item: the first bot-created turn, the waits that ended, the runs. */
/** How a wait ended, by automation id: its run, else its card, the later one winning (waitEndings). */
type WaitEndingFacts = { ending: WaitEnding; on: NonNullable<BotAutomationFacts['on']> }
export type HostMessageContext = { firstKickoffId: string | null; runs: AutomationRunMessage[]; endedWaits: Map<string, WaitEndingFacts> }

function textOf(body: Rec): string {
  return Array.isArray(body.blocks)
    ? body.blocks.flatMap((block) => (isRec(block) && block.type === 'text' && typeof block.text === 'string' ? [block.text] : [])).join('\n')
    : ''
}

/** Read once per chat: what an item's row needs to know of the others. */
export function hostMessageContext(items: readonly Rec[]): HostMessageContext {
  let firstKickoffId: string | null = null
  const runs: AutomationRunMessage[] = []
  const endedWaits = new Map<string, WaitEndingFacts>()
  for (const item of items) {
    const body = isRec(item.body) ? item.body : null
    if (!body) continue
    if (body.kind === 'message' && body.origin === 'bot-created' && firstKickoffId === null) firstKickoffId = String(item.itemId)
    if (body.kind === 'message' && body.origin === 'automation-run') {
      const run = readAutomationRunMessage(body.automationRun)
      if (run) runs.push(run)
      if (run?.wait) endedWaits.set(run.automation.id, { ending: run.wait, on: run.automation.on ?? [] })
    }
    const card = body.kind === 'wait-ended' ? automationName(body.automation) : null
    if (card && isRec(body.ending)) endedWaits.set(card.id, { ending: body.ending as WaitEnding, on: (card as BotAutomationFacts).on ?? [] })
  }
  return { firstKickoffId, runs, endedWaits }
}

/** Orca's words for a host-written item; null for anything Orca draws as an ordinary message or row. */
export function hostMessageWords(item: Rec, context?: HostMessageContext): HostMessageWords | null {
  const body = isRec(item.body) ? item.body : null
  if (!body) return null
  const journal = { itemId: String(item.itemId ?? ''), ...item } as unknown as AgentJournalRenderItem
  if (body.kind === 'message') return messageWords(journal, body, context)
  return cardWords(body, context)
}

function messageWords(journal: AgentJournalRenderItem, body: Rec, context?: HostMessageContext): HostMessageWords | null {
  if (body.role === 'assistant') {
    const title = codexBrowserCompletionTitle(journal)
    if (title !== null) return { kind: 'line', text: title }
    const heartbeat = codexHeartbeatDisplayText(journal)
    const text = heartbeat === undefined ? antigravityAssistantEchoDisplayText(journal) : heartbeat
    return text === undefined ? null : text === null ? { kind: 'hidden' } : { kind: 'text', text }
  }
  if (body.role !== 'user') return null
  // Nobody typed an idle compaction; its compaction row says what happened.
  if (isRec(body.command) && body.command.idle) return { kind: 'hidden' }
  const origin = body.origin
  if (origin === 'automation-run') {
    const run = readAutomationRunMessage(body.automationRun)
    // A malformed run draws as the message it always was.
    if (!run) return null
    return { kind: 'automation-run', lead: automationRunLabel(run, say), name: run.automation.name, mark: automationRunMark(run), instructions: automationRunInstructions(textOf(body), run) }
  }
  if (origin === 'card-answer') return { kind: 'hidden' }
  if (origin === 'bot-created') {
    // The first setup turn shows only when the chat started; a later one says it started again.
    if (!context || context.firstKickoffId === journal.itemId) return { kind: 'hidden' }
    return { kind: 'divider', label: englishTranslate('components.native-chat.botCreated.unnamed', 'Bot created') }
  }
  if (origin === 'took-over') {
    const notice = readTookOverNotice(body.tookOver)
    if (!notice) return { kind: 'hidden' }
    return { kind: 'divider', label: tookOverLabel(notice.workspace), ...(notice.goal ? { goal: notice.goal } : {}) }
  }
  if (origin === 'connector' && body.from === undefined) {
    const asker = readConnectorMessageAsker(body.asker)
    const text = connectorMessageShownText(textOf(body)) ?? textOf(body)
    if (!asker) return { kind: 'unknown-origin', text }
    const view = connectorAskerTagView(asker, englishTranslate)
    return { kind: 'connector', source: asker.source, sender: view.name, label: view.place, text }
  }
  if (typeof origin === 'string' && origin !== 'voice' && origin !== 'typed' && body.from === undefined) {
    return { kind: 'unknown-origin', text: textOf(body) }
  }
  const shown = antigravityUserDisplayText(journal)
  return shown === undefined ? null : shown === null ? { kind: 'hidden' } : { kind: 'text', text: shown }
}

function automationName(value: unknown): { id: string; name: string; once?: unknown; on?: unknown } | null {
  return isRec(value) && typeof value.id === 'string' && typeof value.name === 'string' ? (value as { id: string; name: string }) : null
}

function cardWords(body: Rec, context?: HostMessageContext): HostMessageWords | null {
  switch (body.kind) {
    case 'automation-saved': {
      const automation = automationName(body.automation)
      if (!automation) return null
      if (automation.once) {
        // NativeChatWaitRow: Waiting until it ends (its run or card in this chat), then Wait over.
        const ended = context?.endedWaits.get(automation.id)
        const state = waitRowState(
          { automationSaved: { automation: automation as never }, ...(ended ? { savedWaitEnded: ended.ending, savedWaitEndedOn: ended.on } : {}) },
          undefined,
          Date.now()
        ) ?? { kind: 'waiting', once: automation.once as never }
        return waitLine(automation as BotAutomationFacts, state)
      }
      return { kind: 'event', icon: 'automation', lines: [{ lead: say(body.change === 'updated' ? 'updatedAutomation' : 'createdAutomation'), name: automation.name, after: '' }] }
    }
    case 'wait-ended': {
      const automation = automationName(body.automation)
      if (!automation) return null
      // A run that says the same thing stands for the card.
      const card = { automation, ending: body.ending as never }
      if (context?.runs.some((run) => automationRunCoversWaitEnded(run, card))) return { kind: 'hidden' }
      // NativeChatWaitEndedRow: the same row, ended as the card says.
      return waitLine(automation as BotAutomationFacts, { kind: 'ended', ending: body.ending as WaitEnding, on: (automation as BotAutomationFacts).on ?? [] })
    }
    case 'automation-run-not-started': {
      const run = readAutomationRunMessage(body.run)
      if (!run) return null
      // A later message that carries its run sent it again (foldAutomationRunCards).
      const sentAgain = context?.runs.some((sent) => sent.runId === run.runId)
      return { kind: 'event', icon: 'failed', tone: 'error', lines: [{ lead: say('couldNotStart'), name: run.automation.name, after: sentAgain ? say('sentAgain') : typeof body.error === 'string' ? body.error : '' }] }
    }
    case 'tool-added': {
      const tool = isRec(body.tool) && typeof body.tool.name === 'string' ? body.tool.name : null
      return tool === null ? null : { kind: 'event', icon: 'tool', lines: [{ lead: BOT_TOOL_ADDED_CARD_COPY.added, name: tool, after: '' }] }
    }
    case 'bot-item-note': {
      if (!Array.isArray(body.entries) || typeof body.noteId !== 'string') return null
      const lines = botItemNoteLines(body as never, englishTranslate).map((line): HostEventLine => {
        if (line.kind === 'comment') {
          const lead = englishTranslate('bots.items.chat.commented', 'Commented on {{items}}', { items: '' }).trim()
          return { lead, name: itemChip(line.item), after: line.text }
        }
        const lead = [line.lead, line.chat ? `${line.chat.name} ${line.chat.after}` : '', line.link ? `${line.link.name} ${line.link.after}` : '']
          .filter(Boolean).join(' ').trim()
        return { lead, name: line.items.map(itemChip).join(', '), after: [line.tail, line.detail].filter(Boolean).join(' · ') }
      })
      return lines.length ? { kind: 'event', icon: 'item', lines } : null
    }
    default:
      return null
  }
}

/** Orca's wait row (NativeChatWaitRow.tsx WaitRow :94-106): its label, the automation's name, its status. */
function waitLine(automation: BotAutomationFacts, state: WaitRowState): HostMessageWords {
  const status = waitRowStatus(automation, state, { say, formatTime: formatWaitTime })
  return { kind: 'event', icon: 'wait', lines: [{ lead: waitRowLabel(state, say), name: automation.name, after: status }] }
}

/** Orca's formatWaitTime (components/bots/bot-wait-copy.ts :8-10), in the reader's locale. */
function formatWaitTime(at: number, now = Date.now()): string {
  return new Intl.DateTimeFormat(undefined, botWaitTimeFormat(at, now)).format(at)
}

const itemChip = (item: { number: number; title: string }) => `#${item.number} ${item.title}`
