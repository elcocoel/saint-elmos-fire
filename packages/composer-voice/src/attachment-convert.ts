// fire host file: offer to convert what the agents can't see.
//
// Files the agents cannot see are offered for conversion to formats they can, with a small prompt first. Orca passes a HEIC photo (and AVIF, camera RAW, TIFF,
// BMP) to every agent as a file path, so the agent never sees the picture; Orca shows such a file as its file card
//, and so do we when the reader keeps it.
//
// A small card right above the composer's chip strip, in the overlay language, no
// modal. One card per chat gathers what was attached together ("3 files: …"); Convert or Keep as file; Esc keeps.
// Convert: each file's chip becomes the converted copy's (pending, "Converting <name>…", then stored), which the
// engine makes from the stored original with macOS's sips and puts into Orca's store (attachment_convert.py); a send
// meanwhile waits for it as for an upload. If a conversion fails, the original comes back into
// the draft and the floor's notice says why. Keep as file: the card goes and the file stays as Orca has it.
import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from 'react';

import {
  addNativeChatPendingAttachment,
  failNativeChatPendingAttachment,
  settleNativeChatPendingAttachment,
} from './orca/components/native-chat/attachments/chips/native-chat-pending-attachment-cache';

export type ConvertFile = Readonly<{ path: string; name: string }>;
type Target = 'JPEG' | 'PNG';

const RAW = ['.cr2', '.cr3', '.crw', '.nef', '.nrw', '.arw', '.srf', '.sr2', '.dng', '.raf', '.orf', '.rw2', '.pef', '.srw',
  '.x3f', '.3fr', '.iiq', '.erf', '.mos', '.mrw', '.kdc', '.dcr'];
/** The engine's list (attachment_convert.py CONVERTIBLE): what a file becomes, and what its kind is called. */
const KINDS: Record<string, { target: Target; kind: string }> = {
  '.heic': { target: 'JPEG', kind: 'HEIC photos' },
  '.heif': { target: 'JPEG', kind: 'HEIF photos' },
  '.avif': { target: 'JPEG', kind: 'AVIF images' },
  '.tif': { target: 'PNG', kind: 'TIFF images' },
  '.tiff': { target: 'PNG', kind: 'TIFF images' },
  '.bmp': { target: 'PNG', kind: 'BMP images' },
  ...Object.fromEntries(RAW.map((ext) => [ext, { target: 'JPEG' as Target, kind: 'camera RAW photos' }])),
};

function extension(name: string): string {
  const base = name.split(/[\\/]/).at(-1) ?? name;
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(dot).toLowerCase() : '';
}

export function convertTarget(name: string): Target | null {
  return KINDS[extension(name)]?.target ?? null;
}

/** `IMG_4512.HEIC` → `IMG_4512.jpg` (the engine names the copy the same way). */
export function convertedName(name: string): string {
  const base = name.split(/[\\/]/).at(-1) ?? name;
  const ext = extension(base);
  const stem = ext ? base.slice(0, -ext.length) : base;
  return `${stem || 'image'}${convertTarget(base) === 'PNG' ? '.png' : '.jpg'}`;
}

/** The card's words: what it offers, not why. */
export function convertOfferWords(files: readonly ConvertFile[]): string {
  const targets = [...new Set(files.map((file) => convertTarget(file.name)).filter(Boolean))] as Target[];
  if (files.length === 1) return `${files[0]!.name} · Convert to ${targets[0] ?? 'JPEG'}?`;
  return `${files.length} files · Convert${targets.length === 1 ? ` to ${targets[0]}` : ''}?`;
}

// ── the open offer, per chat ────────────────────────────────────────────────

export type ConvertOffer = Readonly<{ id: string; files: readonly ConvertFile[] }>;
const offers = new Map<string, ConvertOffer>();
const listeners = new Map<string, Set<() => void>>();

function write(chatId: string, offer: ConvertOffer | null): void {
  if (offer) offers.set(chatId, offer);
  else offers.delete(chatId);
  listeners.get(chatId)?.forEach((listener) => listener());
}

export function convertOfferOf(chatId: string): ConvertOffer | null {
  return offers.get(chatId) ?? null;
}

/** A stored file the agent can't see: it joins the chat's open card (one card for what's attached together). */
export function offerConversion(chatId: string, file: ConvertFile): void {
  if (!convertTarget(file.name)) return;
  const open = convertOfferOf(chatId);
  if (open?.files.some((held) => held.path === file.path)) return;
  write(chatId, open ? { ...open, files: [...open.files, file] } : { id: crypto.randomUUID(), files: [file] });
}

/** Keep as file (or Esc): the card goes; the files stay as Orca has them. */
export function dismissConversion(chatId: string): void {
  write(chatId, null);
}

/** A file left the draft (× on its chip, or a send took it): it leaves the card too. */
export function withdrawConversion(chatId: string, path: string): void {
  const open = convertOfferOf(chatId);
  if (!open?.files.some((file) => file.path === path)) return;
  const files = open.files.filter((file) => file.path !== path);
  write(chatId, files.length ? { ...open, files } : null);
}

export function useConvertOffer(chatId: string): ConvertOffer | null {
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
  return useSyncExternalStore(subscribe, () => convertOfferOf(chatId));
}

/** The open card's files that are in the chat's draft (Fire's `attachments`): what the card shows. The offer is made
 *  as an upload settles, a render before Fire's draft holds the file, so a file leaves the card only once
 *  it has been in the draft and gone from it (a send took it); × withdraws it at once (ComposerAttachments' remove). */
export function useOfferedFiles(chatId: string | null, attachments: readonly ConvertFile[]): readonly ConvertFile[] {
  const offer = useConvertOffer(chatId ?? '');
  const drafted = useRef(new Set<string>());
  const offered = useMemo(
    () => (offer ? offer.files.filter((file) => attachments.some((held) => held.path === file.path)) : []),
    [offer, attachments],
  );
  useEffect(() => {
    if (!chatId || !offer) return;
    for (const file of offer.files) {
      if (attachments.some((held) => held.path === file.path)) drafted.current.add(file.path);
      else if (drafted.current.delete(file.path)) withdrawConversion(chatId, file.path);
    }
  }, [chatId, offer, attachments]);
  return offered;
}

// ── Convert ────────────────────────────────────────────────────────────────

type ConvertReply = { ok?: boolean; path?: string; name?: string; error?: string };

/** The engine's conversion of one stored file (POST …/attachments/convert); the copy's store path and name. */
export async function requestConversion(chatId: string, file: ConvertFile, signal?: AbortSignal, fetchImpl: typeof fetch = fetch): Promise<ConvertFile> {
  const reply = await fetchImpl(`/api/chats/${encodeURIComponent(chatId)}/attachments/convert`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path: file.path, name: file.name }),
    signal,
  });
  const body = (await reply.json().catch(() => ({}))) as ConvertReply;
  if (!reply.ok || !body.ok || typeof body.path !== 'string') throw new Error(body.error || `${file.name} couldn't be converted.`);
  return { path: body.path, name: body.name || convertedName(file.name) };
}

export type ConvertHost = {
  /** The file leaves the (focused) chat's draft: its chip becomes the pending copy's. */
  remove: (path: string) => void;
  /** A stored file joins the chat's draft (the copy, or the original back after a failure). */
  settle: (chatId: string, file: ConvertFile) => void;
  notify: (text: string) => void;
  convert?: typeof requestConversion;
};

/** Convert: each file's chip is the pending copy's until the engine answers. */
export function convertOffered(chatId: string, host: ConvertHost): void {
  const offer = convertOfferOf(chatId);
  if (!offer) return;
  dismissConversion(chatId);
  const convert = host.convert ?? requestConversion;
  for (const file of offer.files) {
    const id = crypto.randomUUID();
    const abort = new AbortController();
    const name = convertedName(file.name);
    host.remove(file.path);
    addNativeChatPendingAttachment(chatId, { id, path: '', name, pendingName: name, pendingLabel: `Converting ${file.name}…` }, abort);
    void convert(chatId, file, abort.signal)
      .then((copy) => {
        settleNativeChatPendingAttachment(chatId, id, copy.path, (stored) => host.settle(chatId, { path: stored.path, name: copy.name }));
      })
      .catch((error: unknown) => {
        if (abort.signal.aborted) return; // × on the converting chip: the reader removed it
        failNativeChatPendingAttachment(chatId, id);
        host.settle(chatId, file); // the original comes back, as it was
        host.notify(error instanceof Error ? error.message : `${file.name} couldn't be converted.`);
      });
  }
}

export function clearConvertOffersForTests(): void {
  offers.clear();
}
