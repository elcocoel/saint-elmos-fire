// fire host file: a spoken turn carries the chips waiting in the composer.
// Orca has no spoken turns, so this is the plan's own piece.
//   - After every change to a chat's chips the host tells this door's engine what is staged for it: the stored
//     files' paths and how many are still uploading (POST /api/chats/<id>/attachments/stage, voice_staging.py).
//   - The next spoken turn the engine commits into that chat takes them, waiting while uploads are pending, and says
//     `attachments_consumed`; the VM's wire adapter (modification 14) then clears those chips from that chat's draft.
//   - A file that failed to upload is counted too (`failed`): spoken words then wait in the message box beside it.
//   - A typed send takes its own chips as before; the stage that follows is empty, so nothing goes twice.
//   - Posted once the page has settled (STAGE_SETTLE_MS): an upload that finishes leaves the pending cache one render
//     before its path reaches Fire's draft, and that in-between state ("nothing pending", the new file
//     missing) must never reach the engine, or a spoken turn waiting for the upload would go without it.
'use client';

import { useEffect, useRef } from 'react';

export type StagedChips = Readonly<{ paths: readonly string[]; pending: number; failed?: number }>;

/** How long the chips must stay as they are before they are posted (one render is far shorter). */
export const STAGE_SETTLE_MS = 150;

/** The engine route that holds a chat's staged chips for its next spoken turn. */
export function stageUrl(sessionId: string): string {
  return `/api/chats/${encodeURIComponent(sessionId)}/attachments/stage`;
}

/** Tell this door's engine what `sessionId`'s composer holds (best effort: a refused stage only means words alone). */
export async function stageChips(sessionId: string, chips: StagedChips, fetchImpl: typeof fetch = (...args) => fetch(...args)): Promise<boolean> {
  try {
    const response = await fetchImpl(stageUrl(sessionId), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ paths: chips.paths, pending: chips.pending, ...(chips.failed ? { failed: chips.failed } : {}) }),
    });
    return response.ok;
  } catch {
    return false;
  }
}

/** The key of a staged set, so an unchanged one isn't posted again. */
export function stagedKey(chips: StagedChips): string {
  return `${chips.pending}|${chips.failed ?? 0}|${chips.paths.join('\n')}`;
}

/** Keeps the engine's staged set for the focused chat in step with its chips. */
export function useVoiceStaging(sessionId: string | null, paths: readonly string[], pending: number, failed = 0, settleMs = STAGE_SETTLE_MS): void {
  const last = useRef<{ sessionId: string; key: string } | null>(null);
  const key = stagedKey({ paths, pending, failed });
  useEffect(() => {
    if (!sessionId) return;
    if (last.current?.sessionId === sessionId && last.current.key === key) return;
    const chips = { paths: [...paths], pending, failed };
    const timer = setTimeout(() => {
      last.current = { sessionId, key };
      void stageChips(sessionId, chips);
    }, settleMs);
    return () => clearTimeout(timer);
    // `paths` is read through `key`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId, key, settleMs]);
}
