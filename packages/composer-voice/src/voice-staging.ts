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
//   - The words may be heard on another device than the one whose box holds the picture (the computer hears them while
//     an iPhone is in its photo picker). The engine takes it from any box of the chat and says so on the page's feed
//     (`attachments`): the box is posted again, and the answer's `sent` names the chips to clear. The feed says it on
//     every reconnect too, so a page that was away and an engine that restarted catch up.
//   - A post that didn't arrive goes again every few seconds until one does: the voice can be back before the feed is, and
//     words must never go without a picture, or with one that was taken out, because the engine wasn't told.
'use client';

import { useEffect, useRef } from 'react';
import { onViewChange } from '@elmo/ui/view-changes';
import { ROUTE_WATCH_EVERY_MS } from './phone-voice-recovery';

export type StagedChips = Readonly<{ paths: readonly string[]; pending: number; failed?: number }>;

/** How long the chips must stay as they are before they are posted (one render is far shorter). */
export const STAGE_SETTLE_MS = 150;

/** The engine route that holds a chat's staged chips for its next spoken turn. */
export function stageUrl(sessionId: string): string {
  return `/api/chats/${encodeURIComponent(sessionId)}/attachments/stage`;
}

const BOX_KEY = 'fire.message-box-id.v1';
/** This page's name for its message boxes. Kept as its drafts are, so a reload goes on with the same ones. */
export function boxId(): string {
  try {
    const kept = localStorage.getItem(BOX_KEY);
    if (kept) return kept;
    const made = crypto.randomUUID();
    localStorage.setItem(BOX_KEY, made);
    return localStorage.getItem(BOX_KEY) === made ? made : '';
  } catch {
    return ''; // storage can be blocked: this door's pages without a name share one
  }
}

/** Tell this door's engine what `sessionId`'s composer holds. Answers which of it has been sent already, or null when
 *  it didn't arrive (the next change or reconnect says it again). */
export async function stageChips(sessionId: string, chips: StagedChips, fetchImpl: typeof fetch = (...args) => fetch(...args)): Promise<readonly string[] | null> {
  try {
    const response = await fetchImpl(stageUrl(sessionId), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ paths: chips.paths, pending: chips.pending, ...(chips.failed ? { failed: chips.failed } : {}), page: boxId() }),
    });
    if (!response.ok) return null;
    const { sent } = (await response.json().catch(() => ({}))) as { sent?: unknown };
    return Array.isArray(sent) ? sent.filter((path): path is string => typeof path === 'string') : [];
  } catch {
    return null;
  }
}

/** The key of a staged set, so an unchanged one isn't posted again. */
export function stagedKey(chips: StagedChips): string {
  return `${chips.pending}|${chips.failed ?? 0}|${chips.paths.join('\n')}`;
}

/** Keeps the engine's staged set for the focused chat in step with its chips. `onSent`: a chip a spoken turn has carried. */
export function useVoiceStaging(sessionId: string | null, paths: readonly string[], pending: number, failed = 0, settleMs = STAGE_SETTLE_MS,
  onSent?: (path: string) => void, retryMs = ROUTE_WATCH_EVERY_MS): void {
  const mounted = useRef(true);
  const last = useRef<{ sessionId: string; key: string } | null>(null);
  const key = stagedKey({ paths, pending, failed });
  const settling = useRef(false);
  const again = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const now = useRef({ sessionId, key, paths, pending, failed, onSent });
  now.current = { sessionId, key, paths, pending, failed, onSent };
  const post = useRef(async () => {
    const { sessionId: chat, key: posted, paths: files, pending: uploading, failed: lost } = now.current;
    if (!chat) return;
    const mine = { sessionId: chat, key: posted };
    last.current = mine;
    clearTimeout(again.current);
    const sent = await stageChips(chat, { paths: [...files], pending: uploading, failed: lost });
    if (sent === null && last.current === mine) {
      last.current = null;
      if (mounted.current && now.current.sessionId === chat) again.current = setTimeout(() => { if (!settling.current) void post.current(); }, retryMs);
    }
    if (now.current.sessionId === chat) sent?.forEach((path) => now.current.onSent?.(path)); // a chat left asks again when it is back
  });
  useEffect(() => {
    if (!sessionId) return;
    if (last.current?.sessionId === sessionId && last.current.key === key) return;
    settling.current = true;
    const timer = setTimeout(() => { settling.current = false; void post.current(); }, settleMs);
    return () => { settling.current = false; clearTimeout(timer); };
  }, [sessionId, key, settleMs]);
  // Another chat's box is that chat's to tell, when it is back.
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; clearTimeout(again.current); }; }, [sessionId]);
  // A change still settling goes by the timer above.
  const holds = paths.length + pending + failed > 0;
  useEffect(() => {
    if (!sessionId || !holds) return;
    return onViewChange('attachments', () => { if (!settling.current) void post.current(); });
  }, [sessionId, holds]);
}
