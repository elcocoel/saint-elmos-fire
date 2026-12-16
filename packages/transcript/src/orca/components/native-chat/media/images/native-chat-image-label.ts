// Ported from stablyai/orca @ ccd4592:
//   src/shared/native-chat/native-chat-image-label.ts (isNativeChatPastedImagePath, isNativeChatPastedTextPath,
//     nativeChatImageLabel) and src/renderer/src/components/native-chat/media/images/native-chat-image-label.ts
//   src/shared/agent-session/agent-session-attachments.ts:132-135 (the pasted image's suffixes)
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes: the shared and renderer halves in one file, with Orca's English copy; the basename read inline
// (Orca's getRuntimePathBasename: the last segment of either separator).

/** An image block as Orca's history writes it. */
export type NativeChatImageRefBlock = Readonly<{ type: 'image-ref'; path?: string; url?: string; alt?: string }>;

const AGENT_SESSION_PASTED_IMAGE_SUFFIX_SOURCE = '\\.(?:png|jpg|gif|webp)';
const PASTED_IMAGE_NAME = new RegExp(`^orca-paste-.+${AGENT_SESSION_PASTED_IMAGE_SUFFIX_SOURCE}$`, 'i');

function basename(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;
}

/** Use friendly UI labels for Orca clipboard-image temp filenames. */
export function isNativeChatPastedImagePath(path: string): boolean {
  return PASTED_IMAGE_NAME.test(basename(path));
}

/** True for a long text paste Orca saved as a file (`orca-paste-<ts>-<uuid>.txt`). */
export function isNativeChatPastedTextPath(path: string): boolean {
  return /^orca-paste-.+\.txt$/i.test(basename(path));
}

/** What a chat image is called where it is not drawn: its alt text, else its file's name. */
export function nativeChatImageLabel(block: NativeChatImageRefBlock): string {
  return (
    block.alt?.trim() ||
    (block.path && isNativeChatPastedImagePath(block.path)
      ? 'Pasted image'
      : block.path
        ? basename(block.path)
        : 'Image')
  );
}
