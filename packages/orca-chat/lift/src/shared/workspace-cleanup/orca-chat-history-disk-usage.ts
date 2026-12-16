// Lifted from: orca src/shared/workspace-cleanup/orca-chat-history-disk-usage.ts @ v1.4.309 (6c21a7f1b26f)
// Mode: verbatim
// Modifications: none
const GB = 1024 ** 3

/** Suggest turning on deleted-workspace chat cleanup once the journal reaches 5 GB. */
export const ORCA_CHAT_HISTORY_NOTICE_BYTES = 5 * GB

/** Disk space Orca's own chat history database takes on one host. */
export type OrcaChatHistoryDiskUsage = {
  bytes: number
}
