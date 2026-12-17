// Ported from stablyai/orca @ ccd4592:
//   src/renderer/src/components/native-chat/attachments/chips/native-chat-image-attachment.ts
//   src/shared/image-path-paste.ts (isImageDropPath), src/shared/native-chat/native-chat-image-label.ts
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes (attachments A4): `name` for the chip's label (Fire's draft keeps `{path, name}`); a file that isn't an image
// is a chip too until Orca's pills come (plan A10), so the kind is read from the extension here, as Orca reads it.
// A11: `pendingLabel`, the words of a chip whose file is being converted rather than uploaded.
// `failed`, a chip whose upload failed: it stays, with Retry, until it uploads or is removed.

export type NativeChatComposerImageAttachment = {
  id: string;
  /** Empty while `pending`: the file has no agent-readable path yet. */
  path: string;
  /** The file's name as attached (Fire's draft carries it). */
  name?: string;
  /** Show clipboard thumbnails immediately, without waiting for the upload. */
  previewUrl?: string;
  /** True while the file is still being uploaded. */
  pending?: boolean;
  /** True once its upload failed: it has no path, and holds a send until it uploads or is removed. */
  failed?: boolean;
  /** The file's name while it uploads: a dropped or picked file, not a pasted image. */
  pendingName?: string;
  /** Set on an attachment the draft names but can't send: the file to attach again. */
  unavailableName?: string;
  /** What a pending chip says in place of "Uploading <name>…" (A11: "Converting <name>…"). */
  pendingLabel?: string;
};

const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.svg', '.webp', '.bmp', '.ico']);

/** Orca's isImageDropPath: an image extension on the basename, any case. */
export function isImageDropPath(path: string): boolean {
  const lastDot = path.lastIndexOf('.');
  if (lastDot === -1) return false;
  if (lastDot < Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'))) return false;
  return IMAGE_EXTENSIONS.has(path.slice(lastDot).toLowerCase());
}

function basename(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;
}

/** Orca's pasted-image and pasted-text names. */
export function isNativeChatPastedImagePath(path: string): boolean {
  return /^orca-paste-.+\.(?:png|jpg|gif|webp)$/i.test(basename(path));
}
export function isNativeChatPastedTextPath(path: string): boolean {
  return /^orca-paste-.+\.txt$/i.test(basename(path));
}

/** The chip's words: "Pasted image", "Pasted text", else the file's name. */
export function attachmentLabel(pathOrName: string): string {
  if (isNativeChatPastedImagePath(pathOrName)) return 'Pasted image';
  if (isNativeChatPastedTextPath(pathOrName)) return 'Pasted text';
  return basename(pathOrName);
}
