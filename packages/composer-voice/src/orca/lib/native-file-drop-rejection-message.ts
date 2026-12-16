// Ported from stablyai/orca @ ccd4592:
//   src/renderer/src/lib/native-file-drop-rejection-message.ts
//   src/shared/file-import/native-file-drop.ts (NativeFileDropRejectedPayload)
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes: Orca's English, without its i18n, and only the reason a page's drop can raise:
// too many files. Orca's other reasons (unreadable paths, temp copies, path-list size) come from its desktop main
// process; a page receives the dropped files themselves (Orca's web build: acceptsBrowserFiles).
import { NATIVE_FILE_DROP_MAX_PATHS } from '../components/native-chat/attachments/intake/native-chat-attachment-notices';

export type NativeFileDropRejectedPayload = {
  byteLength: number;
  pathCount: number;
  reason: 'too-many-paths';
  target: 'rejected';
};

export function getNativeFileDropRejectionMessage(_data: NativeFileDropRejectedPayload): {
  description: string;
  title: string;
} {
  return {
    description: `Drop ${NATIVE_FILE_DROP_MAX_PATHS} or fewer files at a time.`,
    title: 'Drop contains too many files.',
  };
}

/** Orca shows a rejection as a toast's title and description; the floor's toast is one line. */
export function nativeFileDropRejectionNotice(data: NativeFileDropRejectedPayload): string {
  const message = getNativeFileDropRejectionMessage(data);
  return `${message.title} ${message.description}`;
}
