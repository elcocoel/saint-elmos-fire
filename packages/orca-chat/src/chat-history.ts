// Orca 1.4.309's chat history size and cleanup, as Fire shows it: Settings > Agents' switch and its size badge, the
// large-history notice, its confirm, and what a deletion's answer says.
// Lifted verbatim (the logic): src/shared/text/format-bytes.ts (formatBytes),
//   src/shared/workspace-cleanup/orca-chat-history-disk-usage.ts (the 5 GB line), .../old-orca-chats.ts (the preview and
//   the deletion's answers, the 10-minute reply window), src/shared/perf-notices/perf-notice-settings.ts (who may see
//   the notice), src/renderer/src/components/perf-notices/perf-notice-ledger.ts (once only, snooze, the daily cap and
//   the launch quiet).
// Ported glue, each with its source lines:
//   components/settings/agents/behavior/DeleteAgentHistoryWithWorkspaceSetting.tsx :54 (the badge only above 0 bytes),
//     :62, :74-76, :83-85, :92-97, :224, :237-240, :294 (the row's words), delete-agent-history-search.ts :37-44 (title,
//     description);
//   components/perf-notices/use-perf-notices.ts :26-36 (the timing), :93-132 (the notice's reads in order: eligible and
//     allowed, the size past the line, then the preview past the line);
//   components/perf-notices/perf-notice-toast.tsx :88-104 (the notice's words), :127 and :138 (it stays until closed;
//     closing snoozes it);
//   components/perf-notices/DeleteOldOrcaChatsDialog.tsx :42-55 (the request), :57-176 (what each answer says), :189-235
//     (the confirm's words).
import { formatBytes } from '../lift/src/shared/text/format-bytes'
import {
  ORCA_CHAT_HISTORY_NOTICE_BYTES,
  type OrcaChatHistoryDiskUsage
} from '../lift/src/shared/workspace-cleanup/orca-chat-history-disk-usage'
import {
  DELETE_OLD_ORCA_CHATS_REPLY_MS,
  type OldOrcaChatsDeletion,
  type OldOrcaChatsPreview
} from '../lift/src/shared/workspace-cleanup/old-orca-chats'
import {
  isOrcaChatHistoryNoticeEligible,
  isPerfNoticeOff,
  type PerfNoticeGlobalSettings
} from '../lift/src/shared/perf-notices/perf-notice-settings'
import {
  canShowPerfNotice,
  recordPerfNoticeShown,
  snoozePerfNotice
} from '../lift/src/renderer/src/components/perf-notices/perf-notice-ledger'

export {
  formatBytes,
  ORCA_CHAT_HISTORY_NOTICE_BYTES,
  DELETE_OLD_ORCA_CHATS_REPLY_MS,
  isOrcaChatHistoryNoticeEligible,
  canShowPerfNotice,
  recordPerfNoticeShown,
  snoozePerfNotice
}
export type { OrcaChatHistoryDiskUsage, OldOrcaChatsDeletion, OldOrcaChatsPreview }

const NOTICE = 'orca-chat-history' as const
const MINUTE = 60_000
const HOUR = 60 * MINUTE

/** use-perf-notices.ts :26-36. */
export const CHAT_HISTORY_TIMING = {
  readIntervalMs: 5 * MINUTE,
  quietRetryMs: 15_000,
  recheckMs: 10 * MINUTE,
  sizeTimeoutMs: 10_000,
  measureIntervalMs: 24 * HOUR,
  measureTimeoutMs: 60_000,
  typingQuietMs: 5_000
} as const

/** Orca's words, as its English defaults say them. */
export const CHAT_HISTORY_COPY = {
  title: 'Delete Orca chats when a workspace is deleted',
  description: "Orca chats from deleted workspaces are removed automatically to free disk space. They can't be recovered.",
  recommended: 'Recommended',
  confirmTitle: 'Delete Orca chats from deleted workspaces?',
  confirmDescription:
    "Orca will delete its chats from workspaces that no longer exist, including ones deleted before today. Chats from workspaces you still have are kept. Deleted chats can't be recovered.",
  cancel: 'Cancel',
  turnOn: 'Turn on',
  freeUpSpace: 'Free up space',
  deleting: 'Deleting old chats…'
} as const

export type ChatHistorySettings = PerfNoticeGlobalSettings & { deleteOrcaChatsWithWorkspace?: boolean }

/** The switch's size badge: "Chat history: 6.2 GB", only when the host says more than nothing. */
export function chatHistoryBadge(usage: OrcaChatHistoryDiskUsage | null | undefined): string | null {
  return usage && usage.bytes > 0 ? `Chat history: ${formatBytes(usage.bytes)}` : null
}

/** The badge's tooltip, naming the host. */
export function chatHistoryBadgeTip(host: string): string {
  return `Space Orca uses for its chat history on ${host}, including chats from workspaces you still have.`
}

/** A failed switch write. */
export function chatHistoryUpdateFailed(host: string): string {
  return `Couldn't update the setting on ${host}.`
}

/** Whether the notice may read at all now: an existing profile with the switch off, not turned off, not capped. */
export function chatHistoryNoticeMayRead(settings: ChatHistorySettings | null | undefined, now: number): boolean {
  return (
    isOrcaChatHistoryNoticeEligible(settings) &&
    !isPerfNoticeOff(settings, NOTICE) &&
    canShowPerfNotice(NOTICE, now)
  )
}

/** Whether the history is past the line that makes the old chats worth measuring. */
export function chatHistoryPastLine(usage: OrcaChatHistoryDiskUsage | null | undefined): boolean {
  return !!usage && usage.bytes >= ORCA_CHAT_HISTORY_NOTICE_BYTES
}

export type ChatHistoryNotice = { id: typeof NOTICE } & OldOrcaChatsPreview

/** The notice from the old chats' preview: only when they too pass the line. */
export function chatHistoryNotice(preview: OldOrcaChatsPreview | null | undefined): ChatHistoryNotice | null {
  return !preview || preview.bytes < ORCA_CHAT_HISTORY_NOTICE_BYTES ? null : { id: NOTICE, ...preview }
}

/** The notice's words. */
export function chatHistoryNoticeWords(notice: Pick<OldOrcaChatsPreview, 'bytes'>): {
  title: string
  description: string
  action: string
} {
  return {
    title: `You have about ${formatBytes(notice.bytes)} of chats from deleted workspaces`,
    description: 'Free up space by removing them.',
    action: CHAT_HISTORY_COPY.freeUpSpace
  }
}

function count(n: number): string {
  return n.toLocaleString('en-US')
}

/** The confirm before old chats are deleted. Orca links "Settings > Agents" inside the description. */
export function deleteOldChatsWords(preview: Pick<OldOrcaChatsPreview, 'chats' | 'bytes'>): {
  title: string
  description: string
  settingsLink: string
  cancel: string
  confirm: string
} {
  const chats = preview.chats === 1 ? 'chat' : 'chats'
  return {
    title: `Free up ${formatBytes(preview.bytes)}?`,
    description: `Deletes ${count(preview.chats)} ${chats} from workspaces you've already deleted. Orca will also delete them automatically from now on (you can turn it off in Settings > Agents). Chats in your current workspaces stay.`,
    settingsLink: 'Settings > Agents',
    cancel: CHAT_HISTORY_COPY.cancel,
    confirm: CHAT_HISTORY_COPY.freeUpSpace
  }
}

/** The deletion's params: Orca's reply window from now. */
export function deleteOldChatsParams(previewId: string, now: number): { previewId: string; replyBy: number } {
  return { previewId, replyBy: now + DELETE_OLD_ORCA_CHATS_REPLY_MS }
}

export type DeletionOutcome = {
  tone: 'error' | 'info' | 'success'
  /** Orca's clock icon on a deletion still running. */
  waiting?: true
  title: string
  description: string | null
  /** "review" says Review setting (after a failure); "change" says Change setting. Both open Settings > Agents. */
  action: { kind: 'review' | 'change'; label: string }
}

/** What a deletion's answer says. `reply-unknown` is also what Fire says when the engine never answers. */
export function deletionOutcome(result: OldOrcaChatsDeletion): DeletionOutcome {
  const change = { kind: 'change' as const, label: 'Change setting' }
  if (result.status !== 'done' && result.status !== 'not-checked' && result.status !== 'still-deleting') {
    const unconfirmed = result.status === 'reply-unknown'
    return {
      tone: 'error',
      title: unconfirmed ? "Couldn't confirm whether old chats were deleted" : "Couldn't delete old chats",
      description: unconfirmed
        ? null
        : result.status === 'setting-unknown'
          ? 'Nothing was deleted.'
          : "Nothing was deleted and the setting wasn't changed.",
      action: { kind: 'review', label: 'Review setting' }
    }
  }
  const automatic = 'Chats from deleted workspaces will now be cleaned up automatically.'
  if (result.status === 'still-deleting') {
    return {
      tone: 'info',
      waiting: true,
      title: 'Still deleting old chats',
      description: `This is taking longer than expected and continues in the background. ${automatic}`,
      action: change
    }
  }
  const noneDeleted = 'No old chats were deleted'
  if (result.status === 'not-checked') {
    return {
      tone: 'info',
      title: noneDeleted,
      description: `Some of your workspace folders couldn't be checked right now, so nothing was deleted yet. ${automatic}`,
      action: change
    }
  }
  if (result.status !== 'done') {
    // Unreachable: each other answer returned above (the type keeps still-deleting beside the failures).
    return { tone: 'info', title: noneDeleted, description: automatic, action: change }
  }
  const left =
    result.left > 0 &&
    (result.left === 1
      ? `${count(result.left)} chat wasn't deleted this time.`
      : `${count(result.left)} chats weren't deleted this time.`)
  const reclaimed = result.bytes > 0 && `About ${formatBytes(result.bytes)} will be freed in the background.`
  const description = [reclaimed, left, automatic].filter(Boolean).join(' ')
  if (result.deleted === 0) {
    return { tone: 'info', title: noneDeleted, description, action: change }
  }
  return {
    tone: 'success',
    title: result.deleted === 1 ? `Deleted ${count(result.deleted)} old chat` : `Deleted ${count(result.deleted)} old chats`,
    description,
    action: change
  }
}
