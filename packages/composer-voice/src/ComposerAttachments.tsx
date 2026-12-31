// Fire host file: Orca's attachments in Fire's composer, Orca's interaction on our
// tokens. Fire's composer files stay as lifted:
//   - Orca's `+` ("Attach file": one click, the picker, any file; NativeChatComposerActions.tsx:180-199) is portalled
//     into Fire's empty `.se-composer-primary-controls`, drawn with Fire's own dock-button markup and classes
//     (`.se-composer-attach`, Fire's add glyph), as Fire's own `+` would be.
//   - Orca's chip strip straddles the card's top edge. Its host is a sibling so Fire's original rounded
//     clip still applies to the composer and its controls. The editor reserves the inner half of the chips.
//   - Paste: a capture-phase listener on the dock runs before Fire's textarea handler and takes clipboard images (as
//     PNG, named orca-paste-…png, shrunk to Orca's limits) and copied files; plain text passes on to Fire's box.
//     A6, Orca's text rules: text of 32 KiB or more, or that would put the message over 256 KB, is stored as
//     a "Pasted text" file (orca-paste-…txt, a chip until Orca's pills come); over 16 MiB is refused with Orca's
//     words; a paste with words and an image together (a rich copy) types the words and attaches the image, as Orca.
//   - Every file goes into Orca's store through the engine (web-agent-session-attachment-upload.ts); a pending chip
//     shows at once and lives in the pending cache (per chat), the settled file joins Fire's draft through `onSettled`
//     (Fire's draft carries the paths into send, steer and held sends). Fire's own chip row is hidden by
//     host CSS; Fire's dormant `+`, menu and uploader stay off (`hasUploadLane` false).
//   - A7: a spoken turn carries the chips. The focused chat's chips (stored paths, and how many still
//     upload) are staged with this door's engine after every change (voice-staging.ts); the engine's
//     `attachments_consumed` clears them from the draft (the VM's wire adapter, modification 14), and the stage's own
//     answer does when the words were heard on another device.
//   - An upload the line cut off goes up again by itself when the line is back (upload-again.ts); its chip stays the
//     uploading one, and the words waiting for it go then.
//   - A failed upload keeps its chip, with Retry and ×; while one is there no send, typed or spoken, goes without it.
//   - A9: a reload brings the draft's files back (draft-keeper.ts). A file Orca's store no longer holds is
//     Orca's dashed chip in its place (native-chat-image-reattach.ts); × removes it; while one is there a send is held
//     with Orca's reason on the floor's notice ("An image couldn't be brought back. Remove it to send.").
//   - A11: a stored file the agent can't see (HEIC/HEIF, AVIF, camera RAW, TIFF, BMP) brings a small card
//     above the chips (ConvertOfferCard.tsx, attachment-convert.ts): Convert swaps each chip for the engine's
//     converted copy; Keep as file (or Esc) leaves it as Orca has it. One card per chat for what came in together.
// Each chat has its own chips: the host draws the focused chat's draft and pending uploads only.
'use client';

import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { SemanticIcon } from '@/shared/control-dock-widgets/SemanticIcon';
import { chatImageUrl } from '@elmo/orca-client/attachments-api';
import { agentSessionPastedImageName, agentSessionPastedTextName } from '@elmo/orca-client/orca/web-agent-session-attachment-upload';
import { FileOpenContext } from '@elmo/transcript/file-open-context';
import { NativeChatFilePreview } from '@elmo/transcript/orca/components/native-chat/media/NativeChatFilePreview';
import { useChatLifecycle } from '@elmo/chat-lifecycle/lifecycle-context';
import { hiddenCharactersNotice, stripComposerPaste } from './composer-text-pieces';
import { NativeChatImageAttachmentPreview } from './orca/components/native-chat/attachments/chips/NativeChatImageAttachmentPreview';
import {
  addNativeChatPendingAttachment,
  failedUploads,
  failNativeChatPendingAttachment,
  nativeChatAttachmentAwaitsLine,
  nativeChatImageRow,
  onNativeChatSendHeld,
  removeNativeChatPendingAttachment,
  retryNativeChatPendingAttachment,
  settleNativeChatPendingAttachment,
  useNativeChatPendingAttachments,
} from './orca/components/native-chat/attachments/chips/native-chat-pending-attachment-cache';
import {
  removeNativeChatUnavailableAttachment,
  useNativeChatUnavailableAttachments,
  withUnavailableAttachments,
} from './orca/components/native-chat/attachments/chips/native-chat-image-reattach';
import { isImageDropPath, isNativeChatPastedTextPath } from './orca/components/native-chat/attachments/chips/native-chat-image-attachment';
import {
  NATIVE_FILE_DROP_MAX_PATHS,
  nativeChatAttachFailedNotice,
  nativeChatTooManyAttachmentsNotice,
} from './orca/components/native-chat/attachments/intake/native-chat-attachment-notices';
import { clipboardAttachmentPayload, clipboardImageAsPng } from './orca/components/native-chat/attachments/paste/native-chat-clipboard-payload';
import { nativeChatTextPaste } from './orca/components/native-chat/paste/native-chat-long-paste';
import { STAGE_SETTLE_MS, useVoiceStaging } from './voice-staging';
import { uploadUntilStored } from './upload-again';
import { ConvertOfferCard } from './ConvertOfferCard';
import { convertOffered, dismissConversion, offerConversion, useOfferedFiles, withdrawConversion } from './attachment-convert';
import { useOffers } from '@elmo/orca-client/offers';
import './composer-attachments.css';
import { motionReduced } from '@elmo/ui/reduced-motion';

export type DraftAttachment = Readonly<{ path: string; name: string }>;

type Hosts = Readonly<{ plus: HTMLElement; strip: HTMLElement; form: HTMLElement }>;

/** Animate extra chips in an already occupied row. A pending → stored replacement
 * keeps its place and doesn't replay the arrival. The first/last chip moves with the edge. */
function animateChipChanges(strip: HTMLElement) {
  const observer = new MutationObserver(records => {
    if (strip.closest('[data-fm-dragging]') || motionReduced()) return;
    const changes = records.flatMap(record => [
      ...[...record.addedNodes].map(node => ({ node, adding: true, next: record.nextSibling })),
      ...[...record.removedNodes].map(node => ({ node, adding: false, next: record.nextSibling })),
    ]).filter(change => change.node instanceof HTMLElement && change.node.matches('.fm-chip:not([inert])'));
    if (!changes.length || changes.some(c => c.adding) && changes.some(c => !c.adding)) return;
    for (const { node, adding, next } of changes) {
      const chip = node as HTMLElement;
      if (!adding) {
        chip.inert = true;
        chip.setAttribute('aria-hidden', 'true');
        strip.insertBefore(chip, next?.parentNode === strip ? next : null);
      }
      const width = chip.offsetWidth;
      const open = { width: `${width}px`, opacity: 1, marginInlineEnd: '0px' };
      const shut = { width: '0px', opacity: 0, marginInlineEnd: `-${getComputedStyle(strip).columnGap}` };
      const animation = chip.animate(adding ? [shut, open] : [open, shut], { duration: 160, easing: 'ease-out' });
      if (!adding) animation.onfinish = () => chip.remove();
    }
  });
  observer.observe(strip, { childList: true });
  return () => observer.disconnect();
}

/** Fire's dock in the same foot as this anchor. */
function dockNear(anchor: HTMLElement | null): HTMLElement | null {
  const scope = anchor?.parentElement;
  return (scope?.querySelector('[data-widget="control-dock"]') as HTMLElement | null) ?? (scope?.querySelector('.se-control-dock') as HTMLElement | null);
}

/**
 * One file to attach: its bytes (a paste's PNG may still be being made), its name, and what to preview at once.
 * `pasted`: a pasted image ("Saving pasted image…"); `label`: what the chip says while it uploads ("Pasted text").
 */
export type IntakeFile = Readonly<{ blob: Blob | Promise<Blob>; name: string; preview: Blob | null; pasted?: boolean; label?: string }>;

/** A long text paste as Orca stores it: a .txt named orca-paste-…txt, which reads as "Pasted text". */
export function pastedTextIntake(text: string): IntakeFile {
  const name = agentSessionPastedTextName(Date.now(), crypto.randomUUID());
  return { blob: new File([text], name, { type: 'text/plain' }), name, preview: null, label: 'Pasted text' };
}

/** Types words into Fire's text box at its selection, as a paste would (its own onChange sees an input event). */
function typeIntoBox(box: HTMLTextAreaElement, text: string): void {
  box.focus();
  if (document.execCommand?.('insertText', false, text)) return;
  const start = box.selectionStart ?? box.value.length;
  const end = box.selectionEnd ?? box.value.length;
  const next = `${box.value.slice(0, start)}${text}${box.value.slice(end)}`;
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(box, next);
  box.setSelectionRange(start + text.length, start + text.length);
  box.dispatchEvent(new Event('input', { bubbles: true }));
}

/** A picked, copied or dropped file, previewed at once when it is an image (Orca's kind comes from the extension). */
export function fileIntake(file: File): IntakeFile {
  return { blob: file, name: file.name, preview: isImageDropPath(file.name) ? file : null };
}

/**
 * Starts uploads for one chat: each file a pending chip at once (Orca: "A chip appears at once with a blob preview",
 * before a paste's PNG is made, so a send pressed straight after waits for it), then Fire's draft once Orca has it.
 */
export function attachFiles(
  sessionId: string,
  files: readonly IntakeFile[],
  onSettled: (sessionId: string, attachment: DraftAttachment) => void,
  notify: (text: string) => void,
): void {
  if (files.length > NATIVE_FILE_DROP_MAX_PATHS) {
    notify(nativeChatTooManyAttachmentsNotice());
    return;
  }
  for (const file of files) {
    const id = crypto.randomUUID();
    const previewUrl = file.preview ? URL.createObjectURL(file.preview) : undefined;
    const upload = (): AbortController => {
      const abort = new AbortController();
      void Promise.resolve(file.blob)
        .then((blob) => uploadUntilStored(sessionId, blob, file.name, abort.signal, (waits) => nativeChatAttachmentAwaitsLine(id, waits)))
        .then((stored) => {
          settleNativeChatPendingAttachment(sessionId, id, stored.path, (settled) => {
            onSettled(sessionId, { path: stored.path, name: settled.name });
            // A11: only a file the agent can't see
            offerConversion(sessionId, { path: stored.path, name: settled.name });
          });
        })
        .catch((error: unknown) => {
          if (abort.signal.aborted) return; // the chip was removed
          failNativeChatPendingAttachment(sessionId, id, upload); // the chip stays, with Retry
          notify(nativeChatAttachFailedNotice([file.label ?? (file.pasted ? 'the pasted image' : file.name)], error instanceof Error ? error.message : String(error)));
        });
      return abort;
    };
    addNativeChatPendingAttachment(sessionId, {
      id, path: '', name: file.name, ...(previewUrl ? { previewUrl } : {}), ...(file.pasted ? {} : { pendingName: file.label ?? file.name }),
    }, upload());
  }
}

/** Where the browser can't anchor the files' row to the card (WebKit before 26: macOS 15 with its first Safari), the
 *  card's edges inside their shared host, kept as the card changes size. Else the row lay over the message's first words. */
export function cardEdges(card: HTMLElement): (() => void) | undefined {
  const host = card.parentElement;
  if (!host || CSS.supports('anchor-scope: all')) return undefined;
  const place = () => {
    host.style.setProperty('--fm-card-left', `${card.offsetLeft}px`);
    host.style.setProperty('--fm-card-right', `${host.clientWidth - card.offsetLeft - card.offsetWidth}px`);
    host.style.setProperty('--fm-card-top', `${card.offsetTop}px`);
  };
  place();
  const sizes = new ResizeObserver(place);
  sizes.observe(card); sizes.observe(host);
  return () => sizes.disconnect();
}

export function ComposerAttachments({
  sessionId,
  attachments,
  onSettled,
  onRemove,
}: {
  /** The focused chat (Fire's selected chat); null shows nothing. */
  sessionId: string | null;
  /** That chat's settled attachments (Fire's draft). */
  attachments: readonly DraftAttachment[];
  /** A stored file joins its chat's draft. */
  onSettled: (sessionId: string, attachment: DraftAttachment) => void;
  /** × on a settled chip. */
  onRemove: (path: string) => void;
}) {
  const anchor = useRef<HTMLSpanElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const [hosts, setHosts] = useState<Hosts | null>(null);
  const [textPreview, setTextPreview] = useState<{ chat: string; path: string } | null>(null);
  // A stored file opens as a sent one does (NativeChatTextAttachments): beside the chat, or over it with no viewer there.
  const viewer = useContext(FileOpenContext);
  const openText = useCallback((path: string) => {
    if (!sessionId) return;
    if (viewer && !isNativeChatPastedTextPath(path)) viewer({ sessionId, path });
    else setTextPreview({ chat: sessionId, path });
  }, [sessionId, viewer]);
  const lifecycle = useChatLifecycle();
  const copyImages = lifecycle !== null; // the window's; the HUD's chips only show
  const notify = useCallback((text: string) => lifecycle?.notify?.(text), [lifecycle]);
  // Every layer for any app: another app's chat gets the +, paste and drop only when that app takes attachments.
  const canAttach = useOffers(sessionId, 'attachmentUpload');
  const pending = useNativeChatPendingAttachments(sessionId ?? '');
  const unavailable = useNativeChatUnavailableAttachments(sessionId ?? '');
  const row = useMemo(
    () => withUnavailableAttachments(nativeChatImageRow(attachments, sessionId ? pending : []), sessionId ? unavailable : []),
    [attachments, pending, unavailable, sessionId],
  );
  // A11: the card for this chat's files the agent can't see, while they are still in the draft.
  const offered = useOfferedFiles(sessionId, attachments);
  // A9: a send this chat's dashed chips held says why, in Orca's words.
  useEffect(() => (sessionId ? onNativeChatSendHeld((scope, reason) => { if (scope === sessionId) notify(reason); }) : undefined), [sessionId, notify]);
  const lastStrip = useRef<HTMLElement | null>(null);
  const rememberStrip = useCallback((node: HTMLDivElement | null) => {
    if (node) lastStrip.current = node;
  }, []);
  const staged = sessionId !== null && row.length > 0;
  // A7: what the next spoken turn into this chat carries.
  const stagedPaths = useMemo(() => attachments.map((file) => file.path), [attachments]);
  useVoiceStaging(sessionId, stagedPaths, pending.filter((chip) => chip.pending).length, sessionId ? failedUploads(sessionId) : 0,
    STAGE_SETTLE_MS, onRemove);

  // Find Fire's slot and form, and follow Fire's composer if it re-creates its markup.
  const attach = useCallback(() => {
    const dock = dockNear(anchor.current);
    const slot = dock?.querySelector('.se-composer-primary-controls') as HTMLElement | null;
    const form = dock?.querySelector('.se-text-composer-widget') as HTMLElement | null;
    setHosts((current) => {
      if (current && slot && form && current.plus.parentElement === slot && current.form === form) return current;
      current?.plus.remove();
      current?.strip.remove();
      if (!slot || !form) return null;
      const plus = document.createElement('span');
      plus.className = 'fm-attach-plus-host';
      slot.prepend(plus);
      const strip = document.createElement('div');
      strip.className = 'fm-attach-strip-host';
      return { plus, strip, form };
    });
  }, []);
  useLayoutEffect(() => {
    attach();
    const scope = anchor.current?.parentElement;
    if (!scope) return;
    const watcher = new MutationObserver((records) => {
      if (records.every((r) => (r.target as Element).closest?.('.fm-attach-plus-host, .fm-attach-strip-host, .fm-attach-strip'))) return;
      attach();
    });
    watcher.observe(scope, { childList: true, subtree: true });
    return () => watcher.disconnect();
  }, [attach]);
  useEffect(() => () => { hosts?.plus.remove(); hosts?.strip.remove(); }, [hosts]);
  // Keep a non-interactive image of the last row while the edge reservation closes.
  // The live chips always belong to React, including pending uploads and preview actions.
  useLayoutEffect(() => {
    if (!hosts || !staged) return;
    const { form, strip } = hosts;
    form.after(strip);
    const stopEdges = cardEdges(form);
    const stopChipMotion = lastStrip.current ? animateChipChanges(lastStrip.current) : undefined;
    return () => {
      stopChipMotion?.();
      stopEdges?.();
      const outgoing = lastStrip.current;
      lastStrip.current = null;
      strip.remove();
      if (!outgoing || !form.isConnected || form.closest('[data-fm-dragging]') || motionReduced()) return;
      // The portal has unmounted. Its detached DOM can finish the transition without
      // refetching an image whose temporary object URL may already be released.
      const snapshot = outgoing;
      snapshot.classList.add('fm-attach-exit');
      snapshot.inert = true;
      snapshot.setAttribute('aria-hidden', 'true');
      queueMicrotask(() => {
        if (!form.isConnected || form.parentElement?.querySelector('.fm-attach-strip-host')) return;
        form.after(snapshot);
        window.setTimeout(() => snapshot.remove(), 160);
      });
    };
  }, [hosts, staged]);

  const start = useCallback((files: readonly IntakeFile[]) => {
    if (!sessionId || !canAttach || files.length === 0) return;
    attachFiles(sessionId, files, onSettled, notify);
  }, [canAttach, notify, onSettled, sessionId]);

  // Paste, before Fire's textarea handler: images and copied files are Orca's; text goes on to Fire's box unless
  // Orca's rules make it a file. The draft's files count towards Orca's 256 KB.
  const attachmentsRef = useRef(attachments);
  attachmentsRef.current = attachments;
  useEffect(() => {
    const dock = dockNear(anchor.current);
    if (!dock || !sessionId || !canAttach) return;
    const onPaste = (event: ClipboardEvent) => {
      const payload = clipboardAttachmentPayload(event.clipboardData);
      if (payload?.kind === 'files') {
        event.preventDefault();
        event.stopPropagation();
        start(payload.files.map(fileIntake));
        return;
      }
      const raw = event.clipboardData?.getData('text/plain') ?? '';
      const box = (event.target instanceof HTMLTextAreaElement ? event.target : dock.querySelector('.se-composer-textarea')) as HTMLTextAreaElement | null;
      // Orca strips hidden characters before it measures a paste or files it (use-native-chat-pasted-text-file.ts).
      const { text, removed } = raw ? stripComposerPaste(box, raw) : { text: '', removed: null };
      const route = text
        ? nativeChatTextPaste(text, {
            value: box?.value ?? '',
            selectionStart: box?.selectionStart ?? null,
            selectionEnd: box?.selectionEnd ?? null,
            attachments: attachmentsRef.current,
          })
        : null;
      // Plain text Fire's box takes as it always has (stripped on its way in, composer-text-pieces.ts).
      if (!payload && (route === null || route === 'type')) return;
      event.preventDefault();
      event.stopPropagation();
      if (route === 'type') {
        if (box) typeIntoBox(box, text);
      } else if (route === 'file') {
        start([pastedTextIntake(text)]);
      } else if (route) {
        notify(route.notice);
      }
      if (removed && (route === 'type' || route === 'file')) notify(hiddenCharactersNotice(removed));
      if (!payload) return;
      // The chip first, previewing the clipboard's own image; the PNG (shrunk to Orca's limits) is made meanwhile.
      start([{ blob: clipboardImageAsPng(payload.image), name: agentSessionPastedImageName(Date.now(), crypto.randomUUID()), preview: payload.image, pasted: true }]);
    };
    dock.addEventListener('paste', onPaste, true);
    return () => dock.removeEventListener('paste', onPaste, true);
  }, [canAttach, hosts, notify, sessionId, start]);

  const onPicked = (event: React.ChangeEvent<HTMLInputElement>) => {
    const files = [...(event.target.files ?? [])];
    event.target.value = '';
    start(files.map(fileIntake));
  };
  const srcOf = useCallback((path: string) => (sessionId ? chatImageUrl(sessionId, path) : null), [sessionId]);
  const remove = useCallback((id: string) => {
    if (sessionId && removeNativeChatPendingAttachment(sessionId, id)) return;
    if (sessionId && removeNativeChatUnavailableAttachment(sessionId, id)) return;
    if (sessionId) withdrawConversion(sessionId, id);
    onRemove(id);
  }, [onRemove, sessionId]);

  const retry = useCallback((id: string) => { if (sessionId) retryNativeChatPendingAttachment(sessionId, id); }, [sessionId]);

  return (
    <>
      <span ref={anchor} className="fm-attach-anchor" aria-hidden="true" />
      {copyImages && textPreview?.chat === sessionId ? (
        <NativeChatFilePreview path={textPreview.path} sessionId={textPreview.chat} onNotice={notify}
          onClose={() => setTextPreview(null)} />
      ) : null}
      {hosts && sessionId && canAttach
        ? createPortal(
            <div className="se-composer-attach fm-attach-plus">
              <button type="button" title="Attach file" aria-label="Attach file" onClick={() => fileInput.current?.click()}>
                <SemanticIcon name="add" />
              </button>
              {/* Orca: openFile + multiSelections, no type filter; a page has <input type=file multiple>. */}
              <input ref={fileInput} type="file" multiple className="fm-attach-input" tabIndex={-1} aria-hidden="true" onChange={onPicked} />
            </div>,
            hosts.plus,
          )
        : null}
      {hosts && sessionId && offered.length > 0
        ? createPortal(
            <ConvertOfferCard
              chatId={sessionId}
              files={offered}
              onKeep={() => dismissConversion(sessionId)}
              onConvert={() => convertOffered(sessionId, { remove: onRemove, settle: onSettled, notify })}
            />,
            hosts.form,
          )
        : null}
      {hosts && staged
        ? createPortal(
            <div ref={rememberStrip} className="fm-attach-strip" aria-label="Attachments">
              {row.map((item) =>
                'id' in item ? (
                  <NativeChatImageAttachmentPreview key={item.id} attachment={item} srcOf={srcOf} onRemove={remove} onRetry={retry} onNotice={notify} copyImage={copyImages} onOpenText={copyImages ? openText : undefined} />
                ) : (
                  <NativeChatImageAttachmentPreview key={item.path} attachment={{ id: item.path, path: item.path, name: item.name }} srcOf={srcOf} onRemove={remove} onNotice={notify} copyImage={copyImages} onOpenText={copyImages ? openText : undefined} />
                ),
              )}
            </div>,
            hosts.strip,
          )
        : null}
    </>
  );
}
