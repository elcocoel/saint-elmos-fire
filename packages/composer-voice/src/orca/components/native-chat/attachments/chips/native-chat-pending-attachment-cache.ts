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
// A failed upload keeps its chip here too, marked `failed`, with what starts it again (`retryNativeChatPendingAttachment`),
// so nothing pasted is lost; it isn't waited for, and holds every send until it uploads or is removed.
// An upload the line cut off stays pending (`nativeChatAttachmentAwaitsLine`): a waiting send waits on, past its bound,
// and the bound counts again from when the line is back. So does one whose page was asleep (a locked phone).
import { useCallback, useSyncExternalStore } from 'react';
import type { NativeChatComposerImageAttachment } from './native-chat-image-attachment';
import { nativeChatSendHoldReason } from './native-chat-image-reattach';

const EMPTY: readonly NativeChatComposerImageAttachment[] = Object.freeze([]);
const pendingCache = new Map<string, readonly NativeChatComposerImageAttachment[]>();
const listeners = new Map<string, Set<() => void>>();
const aborts = new Map<string, AbortController>();
/** What uploads a failed chip's file again, by chip. */
const retries = new Map<string, () => AbortController>();
/** The pending chips whose upload waits for the line, by chip. */
const offline = new Set<string>();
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

/** Not stored yet: uploading, or failed. */
const unstored = (chip: NativeChatComposerImageAttachment) => Boolean(chip.pending || chip.failed);

/** How many of this chat's files failed to upload and are still in its message box. */
export function failedUploads(scopeKey: string): number {
  return nativeChatPendingAttachmentSnapshot(scopeKey).filter((chip) => chip.failed).length;
}

/** A finished chip stays in the queue only to keep its place behind a chip attached before it. */
function trimSettled(queue: readonly NativeChatComposerImageAttachment[]): readonly NativeChatComposerImageAttachment[] {
  const waiting = queue.findIndex(unstored);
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
  offline.delete(id);
  settle(stored);
  const log = settledLog.get(scopeKey) ?? [];
  log.push(stored);
  if (log.length > 256) log.splice(0, log.length - 256);
  settledLog.set(scopeKey, log);
  writePending(scopeKey, trimSettled(current.map((c) => (c.id === id ? { id, path, name: c.name ?? c.pendingName } : c))));
  return true;
}

/** The upload of this pending chip waits for the line (`waits`), or goes on again. */
export function nativeChatAttachmentAwaitsLine(id: string, waits: boolean): void {
  if (waits) offline.add(id);
  else offline.delete(id);
}

/** The upload failed (the host says why). With `retry` the chip stays, marked failed; without, it goes. */
export function failNativeChatPendingAttachment(scopeKey: string, id: string, retry?: () => AbortController): void {
  aborts.delete(id);
  offline.delete(id);
  failures.set(scopeKey, (failures.get(scopeKey) ?? 0) + 1);
  const current = nativeChatPendingAttachmentSnapshot(scopeKey);
  if (retry && current.some((c) => c.id === id)) {
    retries.set(id, retry);
    writePending(scopeKey, current.map((c) => (c.id === id ? { ...c, pending: false, failed: true } : c)));
    return;
  }
  writePending(scopeKey, trimSettled(current.filter((c) => c.id !== id)));
}

/** Retry on a failed chip: it is a pending one again, in its place, and its file uploads again. */
export function retryNativeChatPendingAttachment(scopeKey: string, id: string): void {
  const retry = retries.get(id);
  if (!retry) return;
  retries.delete(id);
  writePending(scopeKey, nativeChatPendingAttachmentSnapshot(scopeKey).map((c) => (c.id === id ? { ...c, pending: true, failed: false } : c)));
  aborts.set(id, retry());
}

/** × on a pending or failed chip: stop its upload and drop it. */
export function removeNativeChatPendingAttachment(scopeKey: string, id: string): boolean {
  const current = nativeChatPendingAttachmentSnapshot(scopeKey);
  const taken = current.find((c) => c.id === id && unstored(c));
  if (!taken) return false;
  retries.delete(id);
  offline.delete(id);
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
    if (!unstored(chip) && held.has(chip.path)) {
      ahead.set(chip.path, waiting);
      waiting = [];
    } else if (unstored(chip)) {
      waiting.push(chip);
    }
  }
  return [...images.flatMap((image) => [...(ahead.get(image.path) ?? []), image]), ...waiting];
}

/** Why a failed upload holds this chat's send, or null. */
function failedUploadReason(scopeKey: string): string | null {
  const count = failedUploads(scopeKey);
  if (count === 0) return null;
  return count === 1 ? "A file didn't upload. Retry it or remove it to send." : "Some files didn't upload. Retry them or remove them to send.";
}

export type PendingWait = Readonly<{ state: 'settled' | 'failed' | 'timeout'; settled: readonly { path: string; name: string }[] }>;

/**
 * Resolves once nothing is uploading in this chat (a send waits, bounded): 'settled' with the files stored meanwhile
 * (the waiting send takes them: the host's draft update may not have rendered yet), 'failed' when an upload ended in
 * failure meanwhile (then nothing is sent), or 'timeout'.
 */
export function waitForPending(scopeKey: string, timeoutMs: number): Promise<PendingWait> {
  const held = nativeChatSendHoldReason(scopeKey) ?? failedUploadReason(scopeKey);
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
    let timer: ReturnType<typeof setTimeout>;
    const bound = () => {
      const due = Date.now() + timeoutMs;
      timer = setTimeout(() => {
        const slept = Date.now() - due > SLEPT_MS;
        if (slept || nativeChatPendingAttachmentSnapshot(scopeKey).some((chip) => offline.has(chip.id))) { bound(); return; }
        waiters.get(scopeKey)?.delete(done);
        resolve({ state: 'timeout', settled: [] });
      }, timeoutMs);
    };
    bound();
    const set = waiters.get(scopeKey) ?? new Set();
    set.add(done);
    waiters.set(scopeKey, set);
  });
}

/** A timer this late means the page was asleep, not that the upload was slow. */
const SLEPT_MS = 5_000;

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
  retries.clear();
  waiters.clear();
  offline.clear();
  failures.clear();
  settledLog.clear();
}
