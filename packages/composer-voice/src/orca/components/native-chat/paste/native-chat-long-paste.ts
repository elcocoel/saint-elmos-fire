// Ported from stablyai/orca @ ccd4592:
//   src/shared/native-chat/input/native-chat-long-paste.ts (the 32 KiB threshold)
//   src/renderer/src/components/native-chat/paste/native-chat-context-paste-limit.ts (16 MiB a paste)
//   src/renderer/src/components/native-chat/paste/use-native-chat-pasted-text-file.ts (when a paste becomes a file)
//   src/shared/rpc-contract/structured-agent-session-message-params.ts (256 KiB of blocks a message)
//   src/shared/utf8-byte-limits.ts (measureUtf8ByteLength), src/shared/clipboard-text.ts (the too-large words)
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes:
//   1. Orca's rule, as one decision for the paste listener: text over 16 MiB is refused with Orca's words; text of
//      32 KiB or more, or text that would put the message over 256 KB, becomes a "Pasted text" file (a chip until
//      Orca's pills come, A10); anything else is typed into Fire's text box as before.
//   2. "Would put the message over" is measured as Orca measures it (the JSON of the blocks): the words with the
//      paste in place, the draft's files as `@path` after them (the engine sends them so), its images as image-refs.
//   3. Orca's refusal when the paste can't be stored ("This paste would put your message over the 256 KB limit…")
//      is kept for a composer with no chat.

export const NATIVE_CHAT_PASTED_TEXT_FILE_THRESHOLD = 32 * 1024;
export const NATIVE_CHAT_CONTEXT_PASTE_MAX_BYTES = 16 * 1024 * 1024;
export const MAX_PROMPT_BYTES = 256 * 1024;
export const CLIPBOARD_TEXT_TOO_LARGE_ERROR = 'Clipboard text is too large for this paste target.';

export function pastedTextTooLargeNotice(): string {
  return 'This paste would put your message over the 256 KB limit for one message. Shorten it, then paste again.';
}

/** UTF-8 bytes of `text`, stopping once past `stopAfterBytes`. */
export function measureUtf8ByteLength(text: string, options: { stopAfterBytes?: number } = {}): { byteLength: number; exceededLimit: boolean } {
  const stopAfterBytes = options.stopAfterBytes;
  let byteLength = 0;
  for (let index = 0; index < text.length; index += 1) {
    const codePoint = text.codePointAt(index) ?? 0;
    byteLength += codePoint < 0x80 ? 1 : codePoint < 0x800 ? 2 : codePoint < 0x10000 ? 3 : 4;
    if (stopAfterBytes !== undefined && Number.isFinite(stopAfterBytes) && byteLength > stopAfterBytes) {
      return { byteLength, exceededLimit: true };
    }
    if (codePoint > 0xffff) {
      index += 1;
    }
  }
  return { byteLength, exceededLimit: false };
}

/** A paste this long becomes a "Pasted text" file attachment instead of prompt text. */
export function isNativeChatLongPaste(text: string): boolean {
  return (
    text.length >= NATIVE_CHAT_PASTED_TEXT_FILE_THRESHOLD ||
    measureUtf8ByteLength(text, { stopAfterBytes: NATIVE_CHAT_PASTED_TEXT_FILE_THRESHOLD - 1 }).exceededLimit
  );
}

const IMAGE_EXTENSIONS = /\.(png|jpe?g|gif|webp|svg|bmp|ico)$/i;

/** Orca's structuredAgentSessionBlocksTooLarge, over the blocks this draft would send. */
export function draftBlocksTooLarge(text: string, attachments: readonly { path: string }[]): boolean {
  const files = attachments.filter((file) => !IMAGE_EXTENSIONS.test(file.path)).map((file) => `@"${file.path}"`);
  const words = [text.trimEnd(), ...files].filter(Boolean).join(' ');
  const blocks = [
    ...(words.trim().length > 0 ? [{ type: 'text', text: words }] : []),
    ...attachments.filter((file) => IMAGE_EXTENSIONS.test(file.path)).map((file) => ({ type: 'image-ref', path: file.path })),
  ];
  return measureUtf8ByteLength(JSON.stringify(blocks), { stopAfterBytes: MAX_PROMPT_BYTES }).exceededLimit;
}

export type NativeChatTextPaste = 'type' | 'file' | { notice: string };

/** What a text paste does: typed, stored as a "Pasted text" file, or refused with Orca's words. */
export function nativeChatTextPaste(
  text: string,
  draft: { value: string; selectionStart: number | null; selectionEnd: number | null; attachments: readonly { path: string }[] },
  canAttach = true,
): NativeChatTextPaste {
  if (measureUtf8ByteLength(text, { stopAfterBytes: NATIVE_CHAT_CONTEXT_PASTE_MAX_BYTES }).exceededLimit) {
    return { notice: CLIPBOARD_TEXT_TOO_LARGE_ERROR };
  }
  const { value, selectionStart, selectionEnd } = draft;
  const next = `${value.slice(0, selectionStart ?? value.length)}${text}${value.slice(selectionEnd ?? value.length)}`;
  const tooLarge = draftBlocksTooLarge(next, draft.attachments);
  const long = isNativeChatLongPaste(text);
  if (!tooLarge && (!long || !canAttach)) {
    return 'type';
  }
  if (!canAttach) {
    return { notice: pastedTextTooLargeNotice() };
  }
  return 'file';
}
