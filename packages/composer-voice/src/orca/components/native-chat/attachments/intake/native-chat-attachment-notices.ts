// Ported from stablyai/orca @ ccd4592:
//   src/renderer/src/components/native-chat/attachments/intake/native-chat-attachment-notices.ts
//   src/shared/file-import/native-file-drop.ts (NATIVE_FILE_DROP_MAX_PATHS)
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes: Orca's English, without its i18n; only the notices a browser intake can raise.

export const NATIVE_FILE_DROP_MAX_PATHS = 256;

/** Name every failed attachment and include their common cause when available. */
export function nativeChatAttachFailedNotice(names: readonly string[], cause = ''): string {
  const files = names.join(', ');
  const reason = cause.trim().replace(/[^.!?。！？]$/u, '$&.');
  return reason ? `Couldn't attach ${files}. ${reason}` : `Couldn't attach ${files}.`;
}

export function nativeChatTooManyAttachmentsNotice(): string {
  return `Attach ${NATIVE_FILE_DROP_MAX_PATHS} or fewer files at a time.`;
}

export function nativeChatAttachmentUnreadableNotice(): string {
  return "Couldn't read the dropped files.";
}
