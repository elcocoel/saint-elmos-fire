// Ported from stablyai/orca @ ccd4592:
//   src/shared/native-chat-text-attachment-references.ts
//   src/shared/file-preview/binary-file-extensions.ts (hasBinaryFileExtension) and image-mime-types.ts
//   src/shared/agent-session/agent-session-attachments.ts (AGENT_SESSION_ATTACHMENTS_DIR_NAME)
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes: the three shared pieces in one file, and, as paths shown as text are ugly,
// three host additions Orca doesn't have: `isCommittedChatAttachmentPath` (Orca's store-path rule without its
// binary-extension filter, so every stored file the words name gets its button, a PDF or a HEIC photo too) and
// `withoutStoreAttachmentRefs` (the words as shown, with those `@path`s taken out; Orca leaves them in the bubble), and
// `withoutPointedNotes` (the same for what the agent reads about a thing the person pointed at on a page).

const AGENT_SESSION_ATTACHMENTS_DIR_NAME = 'agent-session-attachments';

const IMAGE_FILE_EXTENSIONS = ['.png', '.jpg', '.jpeg', '.gif', '.svg', '.webp', '.bmp', '.ico'];
// Keep SVG out of binary extensions because editors open it as source text.
const TEXT_IMAGE_EXTENSIONS = new Set(['.svg']);
const NON_IMAGE_BINARY_EXTENSIONS = [
  // Archives
  '.7z', '.bz2', '.gz', '.jar', '.rar', '.tar', '.tgz', '.war', '.xz', '.zip', '.zst',
  // Audio and video
  '.aac', '.avi', '.flac', '.m4a', '.mkv', '.mov', '.mp3', '.mp4', '.ogg', '.wav', '.webm',
  // Documents
  '.doc', '.docx', '.pdf', '.ppt', '.pptx', '.xls', '.xlsx',
  // Fonts
  '.eot', '.otf', '.ttc', '.ttf', '.woff', '.woff2',
  // Compiled artifacts and datastores
  '.a', '.bin', '.class', '.dll', '.dylib', '.exe', '.idx', '.lockb', '.node', '.o', '.pack', '.pyc', '.pyd', '.so',
  '.sqlite', '.sqlite3', '.wasm',
];
const BINARY_FILE_EXTENSION_SET = new Set([
  ...IMAGE_FILE_EXTENSIONS.filter((extension) => !TEXT_IMAGE_EXTENSIONS.has(extension)),
  ...NON_IMAGE_BINARY_EXTENSIONS,
]);

/** Host: a picture by its name, for whatever opens a file: it shows large instead (NativeChatFilePreview). */
export function isPicturePath(path: string): boolean {
  const name = (path.split(/[\\/]/).at(-1) ?? path).toLowerCase();
  return IMAGE_FILE_EXTENSIONS.some((extension) => name.length > extension.length && name.endsWith(extension));
}

/** Host: a video by its name, as the engine's own table has them (file_kinds.py): it plays in the chat. */
export function isVideoPath(path: string): boolean {
  return /[^\\/]\.(?:mp4|m4v|mov|webm)$/i.test(path);
}

/** Guess by extension only without bytes; use isBinaryBuffer for content-based detection. */
export function hasBinaryFileExtension(filePath: string | undefined): boolean {
  if (filePath === undefined) {
    return false;
  }
  const lowerPath = filePath.toLowerCase();
  const dotIndex = lowerPath.lastIndexOf('.');
  const separatorIndex = Math.max(lowerPath.lastIndexOf('/'), lowerPath.lastIndexOf('\\'));
  // A leading dot is a dotfile (.gitignore), not an extension.
  if (dotIndex <= separatorIndex + 1) {
    return false;
  }
  return BINARY_FILE_EXTENSION_SET.has(lowerPath.slice(dotIndex));
}

export function isCommittedChatAttachmentCandidate(path: string): boolean {
  return !hasBinaryFileExtension(path) && isCommittedChatAttachmentPath(path);
}

/** Host: Orca's committed store-path rule alone, any extension. */
export function isCommittedChatAttachmentPath(path: string): boolean {
  return (
    /^(?:\/|[a-z]:[\\/]|\\\\)/i.test(path) &&
    new RegExp(
      `(?:^|[\\\\/])${AGENT_SESSION_ATTACHMENTS_DIR_NAME}[\\\\/][0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}[\\\\/][^\\\\/]+$`,
      'i',
    ).test(path) &&
    path.split(/[\\/]/).at(-1) !== '.upload.part'
  );
}

export type ChatAttachmentPart = { text: string; path?: string };
/** Discover exact source tokens independently of their presentation. */
export function nativeChatTextAttachmentParts(
  text: string,
  structured: boolean,
  acceptPath: (path: string) => boolean = isCommittedChatAttachmentCandidate,
): ChatAttachmentPart[] {
  if (!structured) {
    return [{ text }];
  }
  const parts: ChatAttachmentPart[] = [];
  const pattern = /@"(?:\\"|[^"])*"|@'[^']*'|@[^\s]+/g;
  let end = 0;
  for (const match of text.matchAll(pattern)) {
    const token = match[0];
    if (token.length > 8192) {
      continue;
    }
    const quoted = token[1] === '"' || token[1] === "'";
    const path = quoted ? (token[1] === '"' ? token.slice(2, -1).replace(/\\"/g, '"') : token.slice(2, -1)) : token.slice(1);
    if (!acceptPath(path)) {
      continue;
    }
    if (match.index! > end) {
      parts.push({ text: text.slice(end, match.index) });
    }
    parts.push({ text: token, path });
    end = match.index! + token.length;
  }
  if (end < text.length) {
    parts.push({ text: text.slice(end) });
  }
  return parts.length ? parts : [{ text }];
}

export function chatTextAttachmentName(path: string, pastedText = 'Pasted text'): string {
  const name = path.split(/[\\/]/).at(-1) ?? path;
  return /^orca-paste-.*\.txt$/.test(name) ? pastedText : name;
}

export function nativeChatTextAttachmentPaths(
  text: string,
  acceptPath: (path: string) => boolean = isCommittedChatAttachmentCandidate,
): string[] {
  return [...new Set(nativeChatTextAttachmentParts(text, true, acceptPath).flatMap((part) => (part.path ? [part.path] : [])))];
}

/**
 * Host: a message's words as the person gave them. What they pointed at is the picture the message carries; Orca's note of
 * it (orca-browser, `formatSingleGrabPayloadAsText`) follows the words for the agent (fire_engine/browser/pointed.py).
 */
export function withoutPointedNotes(text: string): string {
  const at = /(?:^|\n\n)Attached browser context from [^\n]*\n/.exec(text);
  if (!at) return text;
  const files = /(?:\s@(?:"(?:[^"\\]|\\.)*"|\S+))+$/.exec(text); // for an agent that takes no pictures
  return text.slice(0, at.index) + (files?.[0] ?? '');
}

/**
 * Host: the words as shown, without the `@path`s of stored files (their buttons stand for them). The spaces a
 * reference leaves are folded: one space between words, none at a line's ends.
 */
export function withoutStoreAttachmentRefs(text: string): string {
  const parts = nativeChatTextAttachmentParts(text, true, isCommittedChatAttachmentPath);
  if (!parts.some((part) => part.path)) return text;
  const marked = parts.map((part) => (part.path ? '\u0000' : part.text)).join('');
  return marked
    .replace(/[ \t]*(?:\u0000[ \t]*)+/g, (run, offset: number, whole: string) => {
      const before = whole[offset - 1];
      const after = whole[offset + run.length];
      return before === undefined || before === '\n' || after === undefined || after === '\n' ? '' : ' ';
    })
    .trimEnd();
}
