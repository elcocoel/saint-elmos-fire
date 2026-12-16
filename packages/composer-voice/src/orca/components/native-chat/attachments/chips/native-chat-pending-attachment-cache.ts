// Ported from stablyai/orca @ ccd4592:
//   src/renderer/src/components/native-chat/attachments/chips/native-chat-pending-attachment-cache.ts
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes (attachments A4): Orca keys pending chips by its draft scope and moves them with launch drafts and owners.
// Fire keys them by chat: a pending upload belongs to the chat it was added to, whatever pane shows. The same
// rules: a plain module store, so an upload outlives its composer; pending chips keep their attachment order with the
// settled ones (nativeChatImageRow); a settled chip leaves the store once nothing pending is ahead of it; a removed
// chip's upload is aborted. Settling hands the stored file to the host (`settle`: Fire's draft), as Orca appends it to
// its draft store. New: `waitForPending`, so a send pressed during an upload waits for it (Orca disables Send).
// A chip a restored draft couldn't bring back holds the send too (Orca's nativeChatImageSendBlock,
// native-chat-image-reattach.ts): the wait answers 'failed' at once and tells the chat's composer why (onNativeChatSendHeld).
import { useCallback, useSyncExternalStore } from 'react';
import type { NativeChatComposerImageAttachment } from './native-chat-image-attachment';
import { nativeChatSendHoldReason } from './native-chat-image-reattach';

const EMPTY: readonly NativeChatComposerImageAttachment[] = Object.freeze([]);
const pendingCache = new Map<string, readonly NativeChatComposerImageAttachment[]>();
const listeners = new Map<string, Set<() => void>>();
const aborts = new Map<string, AbortController>();
const waiters = new Map<string, Set<() => void>>();
const failures = new Map<string, number>();
/** Every file each chat's uploads stored, in order (what a waiting send takes with it). */
const settledLog = new Map<string, { path: string; name: string }[]>();

/** Keep snapshot identity stable until pending chips change. */
export function nativeChatPendingAttachmentSnapshot(scopeKey: string): readonly NativeChatComposerImageAttachment[] {
  return pendingCache.get(scopeKey) ?? EMPTY;
}

export function hasPendingUploads(scopeKey: string): boolean {
  return nativeChatPendingAttachmentSnapshot(scopeKey).some((chip) => chip.pending);
}

function writePending(scopeKey: string, next: readonly NativeChatComposerImageAttachment[]): void {
  for (const chip of pendingCache.get(scopeKey) ?? []) {
    if (!next.includes(chip) && chip.previewUrl && !next.some((n) => n.previewUrl === chip.previewUrl)) {
      URL.revokeObjectURL(chip.previewUrl);
    }
  }
  if (next.length === 0) pendingCache.delete(scopeKey);
  else pendingCache.set(scopeKey, next);
  listeners.get(scopeKey)?.forEach((listener) => listener());
  if (!next.some((chip) => chip.pending)) {
    const done = waiters.get(scopeKey);
    waiters.delete(scopeKey);
    done?.forEach((resolve) => resolve());
  }
}

export function subscribeToNativeChatPendingAttachments(scopeKey: string, listener: () => void): () => void {
  const scoped = listeners.get(scopeKey) ?? new Set();
  listeners.set(scopeKey, scoped);
  scoped.add(listener);
  return () => {
    scoped.delete(listener);
    if (scoped.size === 0) listeners.delete(scopeKey);
  };
}

export function useNativeChatPendingAttachments(scopeKey: string): readonly NativeChatComposerImageAttachment[] {
  const subscribe = useCallback((listener: () => void) => subscribeToNativeChatPendingAttachments(scopeKey, listener), [scopeKey]);
  return useSyncExternalStore(subscribe, () => nativeChatPendingAttachmentSnapshot(scopeKey));
}

/** A new pending chip at the end of its chat's row; `abort` stops its upload if the chip is removed. */
export function addNativeChatPendingAttachment(scopeKey: string, chip: NativeChatComposerImageAttachment, abort?: AbortController): void {
  if (abort) aborts.set(chip.id, abort);
  writePending(scopeKey, [...nativeChatPendingAttachmentSnapshot(scopeKey), { ...chip, pending: true }]);
}

/** A finished chip stays in the queue only to keep its place behind a chip attached before it. */
function trimSettled(queue: readonly NativeChatComposerImageAttachment[]): readonly NativeChatComposerImageAttachment[] {
  const waiting = queue.findIndex((chip) => chip.pending);
  return waiting === -1 ? [] : queue.slice(waiting);
}

/** The upload finished: hand the stored file to the host (Fire's draft), then drop the chip. False if it was removed. */
export function settleNativeChatPendingAttachment(
  scopeKey: string,
  id: string,
  path: string,
  settle: (attachment: { path: string; name: string }) => void,
): boolean {
  aborts.delete(id);
  const current = nativeChatPendingAttachmentSnapshot(scopeKey);
  const chip = current.find((c) => c.id === id && c.pending);
  if (!chip) return false;
  const stored = { path, name: chip.pendingName ?? chip.name ?? path.split('/').at(-1) ?? path };
  settle(stored);
  const log = settledLog.get(scopeKey) ?? [];
  log.push(stored);
  if (log.length > 256) log.splice(0, log.length - 256);
  settledLog.set(scopeKey, log);
  writePending(scopeKey, trimSettled(current.map((c) => (c.id === id ? { id, path, name: c.name ?? c.pendingName } : c))));
  return true;
}

/** The upload failed: the chip goes (the host says why). */
export function failNativeChatPendingAttachment(scopeKey: string, id: string): void {
  aborts.delete(id);
  failures.set(scopeKey, (failures.get(scopeKey) ?? 0) + 1);
  const current = nativeChatPendingAttachmentSnapshot(scopeKey);
  writePending(scopeKey, trimSettled(current.filter((c) => c.id !== id)));
}

/** × on a pending chip: stop its upload and drop it. */
export function removeNativeChatPendingAttachment(scopeKey: string, id: string): boolean {
  const current = nativeChatPendingAttachmentSnapshot(scopeKey);
  const taken = current.find((c) => c.id === id && c.pending);
  if (!taken) return false;
  aborts.get(id)?.abort();
  aborts.delete(id);
  writePending(scopeKey, trimSettled(current.filter((c) => c !== taken)));
  return true;
}

/** Interleave pending chips by attachment order so completion cannot reorder thumbnails. */
export function nativeChatImageRow<T extends { path: string }>(
  images: readonly T[],
  queue: readonly NativeChatComposerImageAttachment[],
): (T | NativeChatComposerImageAttachment)[] {
  const held = new Set(images.map(({ path }) => path));
  const ahead = new Map<string, NativeChatComposerImageAttachment[]>();
  let waiting: NativeChatComposerImageAttachment[] = [];
  for (const chip of queue) {
    if (!chip.pending && held.has(chip.path)) {
      ahead.set(chip.path, waiting);
      waiting = [];
    } else if (chip.pending) {
      waiting.push(chip);
    }
  }
  return [...images.flatMap((image) => [...(ahead.get(image.path) ?? []), image]), ...waiting];
}

export type PendingWait = Readonly<{ state: 'settled' | 'failed' | 'timeout'; settled: readonly { path: string; name: string }[] }>;

/**
 * Resolves once nothing is uploading in this chat (a send waits, bounded): 'settled' with the files stored meanwhile
 * (the waiting send takes them: the host's draft update may not have rendered yet), 'failed' when an upload ended in
 * failure meanwhile (then nothing is sent), or 'timeout'.
 */
export function waitForPending(scopeKey: string, timeoutMs: number): Promise<PendingWait> {
  const held = nativeChatSendHoldReason(scopeKey);
  if (held) {
    heldListeners.forEach((listener) => listener(scopeKey, held));
    return Promise.resolve({ state: 'failed', settled: [] });
  }
  if (!hasPendingUploads(scopeKey)) return Promise.resolve({ state: 'settled', settled: [] });
  const failedBefore = failures.get(scopeKey) ?? 0;
  const loggedBefore = (settledLog.get(scopeKey) ?? []).length;
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      const settled = (settledLog.get(scopeKey) ?? []).slice(loggedBefore);
      resolve({ state: (failures.get(scopeKey) ?? 0) > failedBefore ? 'failed' : 'settled', settled });
    };
    const timer = setTimeout(() => { waiters.get(scopeKey)?.delete(done); resolve({ state: 'timeout', settled: [] }); }, timeoutMs);
    const set = waiters.get(scopeKey) ?? new Set();
    set.add(done);
    waiters.set(scopeKey, set);
  });
}

const heldListeners = new Set<(scopeKey: string, reason: string) => void>();

/** A9: a send this chat's chips held, and Orca's reason (the composer puts it on the floor's notice). */
export function onNativeChatSendHeld(listener: (scopeKey: string, reason: string) => void): () => void {
  heldListeners.add(listener);
  return () => {
    heldListeners.delete(listener);
  };
}

export function clearNativeChatPendingAttachmentsForTests(): void {
  pendingCache.clear();
  aborts.clear();
  waiters.clear();
  failures.clear();
  settledLog.clear();
}
