// Ported from stablyai/orca @ ccd4592:
//   src/renderer/src/components/native-chat/attachments/chips/native-chat-image-reattach.ts
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes:
//   1. Orca's rules as they are: a chip the draft names but can't bring back (`unavailableName`) holds Send, with
//      Orca's reason ("An image couldn't be brought back. Remove it to send."); English, no i18n.
//   2. Where those chips live: Orca keeps them in its composer's own list. Fire's draft carries only files the agent
//      can read (`{path, name}`), so the ones a restored draft couldn't bring back are kept here, per chat, in a plain
//      module store (as the pending cache keeps uploads), each with the place it had among the draft's files, until
//      the reader removes it (×). The pending cache's send wait asks `nativeChatSendHoldReason` (holdSendsWhile).
//   3. Orca's unavailable chips are only ever images; a gone file (a chip here until Orca's pills, plan A10) holds
//      Send with the same sentence, "file" for "image".
import { useCallback, useSyncExternalStore } from 'react';
import { isImageDropPath, type NativeChatComposerImageAttachment } from './native-chat-image-attachment';

/** Missing images hold Send; offer removal because pasted images cannot always be reattached. */
export function nativeChatAttachImagesAgainReason(attachments: readonly NativeChatComposerImageAttachment[]): string | null {
  const count = attachments.filter((attachment) => attachment.unavailableName !== undefined).length;
  if (count === 0) return null;
  return count === 1 ? "An image couldn't be brought back. Remove it to send." : "Some images couldn't be brought back. Remove them to send.";
}

/** A chip still saving, or one to attach again, has no path the agent can read yet. */
export function nativeChatImagesHoldSend(attachments: readonly NativeChatComposerImageAttachment[]): boolean {
  return attachments.some((attachment) => attachment.pending || attachment.unavailableName !== undefined);
}

export function nativeChatImageSendBlock(attachments: readonly NativeChatComposerImageAttachment[]): {
  holdsSend: boolean;
  reason: string | null;
} {
  return { holdsSend: nativeChatImagesHoldSend(attachments), reason: nativeChatAttachImagesAgainReason(attachments) };
}

// ── the chips a restored draft couldn't bring back, per chat ────────────────

/** An unavailable chip, and the draft file it stood before (null: after them all), so the row keeps its order. */
export type NativeChatUnavailableAttachment = NativeChatComposerImageAttachment & { unavailableName: string; before: string | null };

const EMPTY: readonly NativeChatUnavailableAttachment[] = Object.freeze([]);
const unavailable = new Map<string, readonly NativeChatUnavailableAttachment[]>();
const listeners = new Map<string, Set<() => void>>();

function write(chatId: string, next: readonly NativeChatUnavailableAttachment[]): void {
  if (next.length === 0) unavailable.delete(chatId);
  else unavailable.set(chatId, next);
  listeners.get(chatId)?.forEach((listener) => listener());
}

export function nativeChatUnavailableAttachments(chatId: string): readonly NativeChatUnavailableAttachment[] {
  return unavailable.get(chatId) ?? EMPTY;
}

/** The draft named these files but they're gone: keep each as Orca's dashed chip in its place. */
export function addNativeChatUnavailableAttachments(
  chatId: string,
  chips: readonly { name: string; before: string | null }[],
): void {
  if (chips.length === 0) return;
  const added = chips.map(({ name, before }) => ({ id: `unavailable:${crypto.randomUUID()}`, path: '', name, unavailableName: name, before }));
  write(chatId, [...nativeChatUnavailableAttachments(chatId), ...added]);
}

/** × on an unavailable chip. False when the id isn't one of them. */
export function removeNativeChatUnavailableAttachment(chatId: string, id: string): boolean {
  const current = nativeChatUnavailableAttachments(chatId);
  if (!current.some((chip) => chip.id === id)) return false;
  write(chatId, current.filter((chip) => chip.id !== id));
  return true;
}

export function useNativeChatUnavailableAttachments(chatId: string): readonly NativeChatUnavailableAttachment[] {
  const subscribe = useCallback(
    (listener: () => void) => {
      const scoped = listeners.get(chatId) ?? new Set();
      listeners.set(chatId, scoped);
      scoped.add(listener);
      return () => {
        scoped.delete(listener);
        if (scoped.size === 0) listeners.delete(chatId);
      };
    },
    [chatId],
  );
  return useSyncExternalStore(subscribe, () => nativeChatUnavailableAttachments(chatId));
}

/** The draft's files with the unavailable chips back in their places. */
export function withUnavailableAttachments<T extends { path: string }>(
  row: readonly T[],
  chips: readonly NativeChatUnavailableAttachment[],
): (T | NativeChatUnavailableAttachment)[] {
  if (chips.length === 0) return [...row];
  const placed = new Set<NativeChatUnavailableAttachment>();
  const out: (T | NativeChatUnavailableAttachment)[] = [];
  for (const item of row) {
    for (const chip of chips) {
      if (chip.before !== null && chip.before === item.path && !placed.has(chip)) {
        out.push(chip);
        placed.add(chip);
      }
    }
    out.push(item);
  }
  return [...out, ...chips.filter((chip) => !placed.has(chip))];
}

/** Why this chat's send is held, in Orca's words, or null (the pending cache's send wait asks this). Orca's chips are
 *  only ever images (its files are pills in the text); a gone file here gets the same sentence with "file". */
export function nativeChatSendHoldReason(chatId: string): string | null {
  const chips = nativeChatUnavailableAttachments(chatId);
  if (chips.every((chip) => isImageDropPath(chip.unavailableName))) return nativeChatAttachImagesAgainReason(chips);
  return chips.length === 1 ? "A file couldn't be brought back. Remove it to send." : "Some files couldn't be brought back. Remove them to send.";
}

export function clearNativeChatUnavailableAttachmentsForTests(): void {
  unavailable.clear();
}
