// A worker's row under its chat in a bot's Chats tab, in Orca's words (BotChatTreeWorkerRow.tsx and
// WorkerActivityRow.tsx, kept under lift/ref): what its time slot says, its line 2, whether it is still open (so it
// can be stopped), its Stop's name, and what a stop left unproven (stop-orchestration-worker.ts unconfirmedStop, on
// the lifted orchestration-worker-stop-receipt.ts). The time is Orca's formatNativeChatDuration (lifted, runtime).
//
// Fire's page is a paired window: Orca names no host there (use-bot-host-label.ts, isPairedWebClientWindow), so an
// unreachable worker reads "Status unknown" and line 2 has no "on <host>", as in Orca's own paired window.
import { formatNativeChatDuration } from '../lift/src/shared/native-chat/transcript/turns/native-chat-duration'
import { isHelperStopDone } from '../lift/src/shared/orchestration/workers/orchestration-worker-stop-receipt'
import { label } from './settings'

/** A worker as the engine passes it (fire_engine/orca_bot_page.py worker_view, from BotChatTreeWorker). */
export type ChatWorker = {
  key: string
  title: string
  state: string
  startedAt?: number
  settledAt?: number
  agent?: string
  summary?: string
  branch?: string
  note?: string
  waitsOnBackground?: true
  idle?: true
  dispatchId?: string
  chat?: string
}

/** botChatTreeWorkerRunning: still open, so it can be stopped and its row stays bright. */
export function workerOpen(worker: ChatWorker): boolean {
  return ['running', 'needs-you', 'asking-bot', 'unreachable'].includes(worker.state)
}

/** Elapsed: the time it has run, counting while it runs; null for a settled one with no honest end. */
export function workerElapsed(worker: ChatWorker, now: number): string | null {
  const end = worker.state === 'running' ? now : worker.settledAt
  if (end === undefined || !worker.startedAt) return null
  return formatNativeChatDuration(Math.max(0, (end - worker.startedAt) / 1000))
}

/** Meta, in its order: what its time slot says in place of the time; null when the time shows. `tone` 'ask' for
 *  Needs you. (Orca's narrow row says "Asking" alone; Fire's panel keeps the bot's name.) */
export function workerMeta(worker: ChatWorker, botName: string): { text: string; tone?: 'ask' } | null {
  if (worker.state === 'unreachable') return { text: label('bots.chats.statusUnknown') }
  if (worker.state === 'needs-you') return { text: label('bots.chats.needsYou'), tone: 'ask' }
  if (worker.waitsOnBackground) return { text: label('bots.activity.waitsOnBackground') }
  if (worker.idle) return { text: label('components.native-chat.workerDock.idle') }
  if (worker.state === 'asking-bot') {
    return { text: label('bots.chats.askingBot', { name: botName }) }
  }
  return null
}

function noteLabel(note: string | undefined): string | null {
  switch (note) {
    case 'handed-over':
      return label('bots.chats.handedOver')
    case 'from-closed-chat':
      return label('bots.chats.fromClosedChat')
    case 'automation-terminal':
      return label('bots.chats.automationTerminal')
    default:
      return null
  }
}

/** Line 2 of a search's worker hit, listed apart from its chat: the chat, a note, the branch. */
export function workerLine(worker: ChatWorker, chat: string): string {
  return [chat, noteLabel(worker.note), worker.branch ?? null].filter(Boolean).join(' · ')
}

/** The look its icon takes (BotChatTreeWorkerRow's icon): a background wait or idle over its state. */
export function workerLook(worker: ChatWorker): string {
  if (worker.waitsOnBackground) return 'monitoring'
  if (worker.idle) return 'idle'
  return worker.state
}

/** Stop's words and its accessible name (WorkerActivityRow). */
export function workerStopLabels(title: string): { text: string; name: string } {
  return { text: label('bots.activity.stop'), name: label('bots.activity.stopWorker', { value0: title }) }
}

type StopReceipt = {
  state?: string | null
  lastError?: string | null
  warning?: string | null
  next?: string | null
  helperStopError?: string | null
  helperWarning?: string | null
  helpers?: { outcome: string; lastError?: string | null }[] | null
}

/** What a stop left unproven, as Orca says it (stopOrchestrationWorker's notStopped): null when it is done. A worker
 *  not settled, or a helper under it whose stop isn't done; anything unproven is said, never assumed. A stop that
 *  failed may still have reached the host, so its error is said the same way. `name` is the worker as its row shows it. */
export function workerStopProblem(
  outcome: { receipt: unknown } | { error: string },
  name: string
): { title: string; reason: string | null } | null {
  const unconfirmed = label('components.native-chat.workers.stopUnconfirmed')
  if ('error' in outcome) return { title: unconfirmed, reason: outcome.error || null }
  const receipt = (outcome.receipt && typeof outcome.receipt === 'object' ? outcome.receipt : {}) as StopReceipt
  if (!['stopped', 'succeeded', 'failed'].includes(receipt.state ?? '')) {
    return { title: unconfirmed, reason: receipt.lastError || receipt.warning || receipt.next || null }
  }
  const pending = (receipt.helpers ?? []).filter((helper) => !isHelperStopDone(helper as { outcome: never }))
  if (receipt.helperStopError || pending.length > 0 || receipt.helperWarning) {
    const reason = pending.find((helper) => helper.lastError)?.lastError
    return {
      title: label('components.native-chat.workers.stopHelperUnconfirmed', {
        agent: name || label('auto.lib.activateAiVaultStructuredSession.theAgent')
      }),
      reason: receipt.helperStopError || reason || receipt.helperWarning || null
    }
  }
  return null
}
