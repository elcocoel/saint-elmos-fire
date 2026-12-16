// fire host file: a half-typed message survives a reload.
//
// Fire keeps each conversation's composer draft in its workspace cache (IndexedDB), so a reload
// gives the words back. Fire's VM keeps drafts in memory only (useSwitchBoardVM.ts, "drafts: in memory,
// per chat"), so a reload lost them. This keeps the subset Fire has: the unsent text of each chat,
// in this browser (per door, like the other preferences).
//
// The draft's files come back too, as Orca's drafts keep their images
// (orca:src/renderer/src/components/native-chat/drafts/native-chat-composer-draft-storage.ts). Each kept file is a
// store path with its name (`{path, name}`, Fire's draft). On the way back the engine is asked whether each is still
// in Orca's store (one byte through `GET …/attachment-text`; unsent uploads are swept after 7 days): one that is goes
// back into the draft (and so into a send, and into a spoken turn through the voice staging); one that isn't becomes
// Orca's dashed chip in its place (native-chat-image-reattach.ts), which holds the send until it is removed. The
// words wait for that answer, so text and files come back together, into an empty composer only.
//
// A submission in flight is never kept or restored: Fire needs its admitted-or-not read to bring one back safely,
// and without it a restored send could go twice (Fire's submit empties the draft's words and files meanwhile).
'use client';

import { useEffect, useRef } from 'react';
import type { SetStateAction } from 'react';

import type { DraftSource } from './draft-store';

import { chatAttachmentTextUrl } from '@elmo/orca-client/attachments-api';
import { addNativeChatUnavailableAttachments } from './orca/components/native-chat/attachments/chips/native-chat-image-reattach';

const KEY = 'fire.drafts.v1';
/** Like Fire's cache bound (DEFAULT_TRANSCRIPT_CACHE_LIMIT = 50): the newest drafts are kept. */
export const DRAFT_LIMIT = 50;

export type KeptFile = Readonly<{ path: string; name: string }>;
type Saved = Record<string, { value: string; attachments?: KeptFile[]; at: number }>;

function readAll(): Saved {
  try {
    const raw = globalThis.localStorage?.getItem(KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Saved) : {};
  } catch {
    return {};
  }
}

function writeAll(saved: Saved): void {
  try {
    const kept = Object.entries(saved)
      .sort(([, a], [, b]) => b.at - a.at)
      .slice(0, DRAFT_LIMIT);
    if (kept.length === 0) globalThis.localStorage?.removeItem(KEY);
    else globalThis.localStorage?.setItem(KEY, JSON.stringify(Object.fromEntries(kept)));
  } catch {
    // Storage full or blocked: the draft stays in memory, as before.
  }
}

function keptFiles(value: unknown): KeptFile[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((file) =>
    file && typeof file === 'object' && typeof file.path === 'string' && file.path && typeof file.name === 'string'
      ? [{ path: file.path, name: file.name }]
      : [],
  );
}

/** A chat's kept words and files, or null when it keeps neither. */
export function readSavedDraft(chatId: string): { value: string; attachments: KeptFile[] } | null {
  const entry = readAll()[chatId];
  if (!entry) return null;
  const value = typeof entry.value === 'string' ? entry.value : '';
  const attachments = keptFiles(entry.attachments);
  return value.length > 0 || attachments.length > 0 ? { value, attachments } : null;
}

export function readDraft(chatId: string): string | null {
  const value = readSavedDraft(chatId)?.value;
  return value ? value : null;
}

export function writeDraft(chatId: string, value: string, attachments: readonly KeptFile[] = []): void {
  const saved = readAll();
  const files = keptFiles(attachments);
  if (value.length > 0 || files.length > 0) saved[chatId] = { value, ...(files.length ? { attachments: files } : {}), at: Date.now() };
  else if (chatId in saved) delete saved[chatId];
  else return;
  writeAll(saved);
}

/** Is a kept store file still in Orca's store? Only the engine's "not there" answers (404, 422) say no; anything else
 *  (Orca down, no network) keeps the file, so a passing failure never drops a chip. */
export type StoreFileCheck = (chatId: string, path: string) => Promise<boolean>;

export const storeFileStillThere: StoreFileCheck = async (chatId, path) => {
  try {
    const reply = await fetch(chatAttachmentTextUrl(chatId, { path, offset: 0, length: 1 }));
    return !(reply.status === 404 || reply.status === 422);
  } catch {
    return true;
  }
};

type Draft = { value: string; attachments?: readonly KeptFile[]; pendingSubmission?: unknown };

/** How long typing may pause before its words are written (a reload, a hidden page or another chat writes at once). */
export const DRAFT_SAVE_PAUSE_MS = 400;

/** Only the words of a kept draft changed (same chat, words before and after, same files): such a write can wait. */
export function wordsOnly(last: { chat: string; value: string; files: unknown } | null, chat: string, value: string, files: unknown): boolean {
  return !!last && last.chat === chat && last.files === files && last.value.length > 0 && value.length > 0;
}

/** The VM fields this needs: the lane chat, its drafts' store with the chat's scope, and the setter bound to it. */
export type DraftHost<D extends Draft> = DraftSource<D> & {
  selectedOrcaChatId: string | null;
  setSelectedDraft: (action: SetStateAction<D>) => void;
};

/**
 * Keep the lane chat's draft (its words and files) in this browser and give it back after a reload.
 * The restore happens once per chat the lane selects, and only into an empty composer.
 * It follows the drafts' store by subscription (draft-store.ts), so a keystroke saves without rendering the window.
 */
export function useDraftKeeper<D extends Draft>(vm: DraftHost<D>, check: StoreFileCheck = storeFileStillThere): void {
  const chatId = vm.selectedOrcaChatId;
  const { drafts, draftScope: scope } = vm;
  const setDraft = vm.setSelectedDraft;
  const restoredFor = useRef<string | null>(null);
  /** The chat whose files are being checked: its save waits, so the empty composer can't erase them meanwhile. */
  const restoring = useRef<{ chat: string } | null>(null);
  /** The words and files last saved, and for which chat: a save runs only when one of them changed. */
  const saved = useRef<{ chat: string; value: string; files: readonly KeptFile[] | undefined } | null>(null);
  const current = useRef({ chatId, setDraft, draft: () => drafts.selected(scope) });
  current.current = { chatId, setDraft, draft: () => drafts.selected(scope) };

  useEffect(() => {
    if (!chatId) {
      restoring.current = null;
      restoredFor.current = null;
      return;
    }
    // Typing changes the words on every key: those writes wait for a pause in typing (each one reads, parses and
    // writes every kept draft), and go out at once when the page hides or goes, or the chat changes. A draft that
    // starts or ends, or whose files change, is written at once (a sent message must never come back).
    let timer: ReturnType<typeof setTimeout> | undefined;
    let pending: (() => void) | null = null;
    const flush = () => {
      clearTimeout(timer);
      timer = undefined;
      const write = pending;
      pending = null;
      write?.();
    };
    const save = () => {
      if (restoring.current?.chat === chatId) return;
      const { value, attachments: files } = drafts.selected(scope);
      const last = saved.current;
      if (last && last.chat === chatId && last.value === value && last.files === files) return;
      saved.current = { chat: chatId, value, files };
      pending = () => writeDraft(chatId, value, files ?? []);
      if (wordsOnly(last, chatId, value, files)) { if (timer === undefined) timer = setTimeout(flush, DRAFT_SAVE_PAUSE_MS); }
      else flush();
    };
    const hidden = () => { if (document.visibilityState === 'hidden') flush(); };
    const restore = () => {
      restoring.current = null;
      restoredFor.current = chatId;
      const kept = readSavedDraft(chatId);
      const { value, attachments: files } = drafts.selected(scope);
      if (!kept || value || files?.length) return;
      const fill = (keep: readonly KeptFile[]) =>
        (draft: D): D =>
          draft.value || draft.attachments?.length || draft.pendingSubmission
            ? draft
            : { ...draft, value: kept.value, ...(keep.length ? { attachments: keep.map((file) => ({ ...file })) } : {}) };
      if (kept.attachments.length === 0) {
        // setDraft is the VM's, bound to this chat's scope in the same render as chatId. The words come back before
        // the save below reads the store, so the still-empty composer can't erase them.
        setDraft(fill([]));
        return;
      }
      const restoring_ = { chat: chatId };
      restoring.current = restoring_;
      void Promise.all(kept.attachments.map((file) => check(chatId, file.path).catch(() => true))).then((there) => {
        // A fresh selection can start another check of this same draft.
        if (restoring.current !== restoring_ || current.current.chatId !== chatId) return;
        restoring.current = null;
        const now = current.current.draft();
        // Something was typed, attached or sent meanwhile: that composer is the reader's now, as for the words.
        if (now.value || now.attachments?.length || now.pendingSubmission) {
          writeDraft(chatId, now.pendingSubmission ? '' : now.value, now.attachments ?? []);
          return;
        }
        const keep = kept.attachments.filter((_, i) => there[i]);
        current.current.setDraft(fill(keep));
        // Each gone file is Orca's dashed chip, before the next kept file that came after it.
        addNativeChatUnavailableAttachments(
          chatId,
          kept.attachments.flatMap((file, i) =>
            there[i] ? [] : [{ name: file.name, before: kept.attachments.slice(i + 1).find((_, j) => there[i + 1 + j])?.path ?? null }],
          ),
        );
      });
    };
    if (restoredFor.current !== chatId) restore();
    save();
    const unsubscribe = drafts.subscribe(save);
    const listens = typeof window !== 'undefined' && typeof document !== 'undefined';
    if (listens) { window.addEventListener('pagehide', flush); document.addEventListener('visibilitychange', hidden); }
    return () => {
      unsubscribe();
      if (listens) { window.removeEventListener('pagehide', flush); document.removeEventListener('visibilitychange', hidden); }
      flush();
    };
    // setDraft follows the scope; the check is the caller's constant.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chatId, drafts, scope]);
}
