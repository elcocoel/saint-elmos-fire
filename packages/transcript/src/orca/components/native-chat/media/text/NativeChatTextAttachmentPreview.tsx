// Ported from stablyai/orca @ ccd4592:
//   src/renderer/src/components/native-chat/media/text/NativeChatTextAttachmentPreview.tsx
//   (native-chat-text-attachment-error.ts: its English is the message itself, so it isn't needed without i18n)
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes:
//   1. The same preview: the file's name ("Pasted text" for a long paste), its size in bytes ("Text attachment"
//      until known), Copy contents (refused over 16 MB: "This file is too large to copy. Save it instead."), Save
//      file, Cancel while busy, the error with Retry, and the text read a viewport at a time.
//   2. A real modal of our own instead of Radix Dialog (as the viewer and the hand-off dialog ports): a portal on
//      <body>, aria-modal, Escape and the backdrop close it, focus goes to the dialog and back to the opener, and
//      Fire's push-to-talk leaves Space alone while it is open.
//   3. Copy writes through the browser's clipboard; "Copied contents" goes to the host's one-line notice (the
//      floor's lifecycle toast) instead of sonner. Save file is Orca's web branch (a download of the bytes).
//   4. shadcn's corner close (its DialogContent's own X) is a Phosphor X button, "Close".
//   6. A PDF shows its pages in Fire's PDF viewer in place of the text (Orca: only that it isn't text). Save file is
//      the engine's own bytes of the file (saveChatFile), as from the file's card; a paste not stored yet is saved from
//      memory, as Orca does.
//   5. The reader is the engine's route for this chat (native-chat-text-attachment-read.ts); Tailwind becomes
//      fm-text-* (native-chat-text-attachments.css, Fire's tokens); i18n is English.
'use client';

import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { chatFileUrl, saveChatFile } from '@elmo/orca-client/attachments-api';
import { useDismiss } from '@elmo/ui/dismiss';
import { SurfaceHead } from '@elmo/ui/SurfaceHead';
import { FileText } from '@phosphor-icons/react';
import { createAttachmentTextPreviewHook } from '../../../../shared/attachment-text/use-attachment-text-preview';
import { ATTACHMENT_TEXT_COPY_MAX_BYTES } from '../../../../shared/attachment-text/attachment-text-source';
import { chatTextAttachmentName } from '../../../../shared/native-chat-text-attachment-references';
import { AttachmentTextScrollView } from './AttachmentTextScrollView';
import { createChatAttachmentReader } from './native-chat-text-attachment-read';
import './native-chat-text-attachments.css';

const PdfPages = lazy(async () => {
  await import('@elmo/files/files.css');
  return import('@elmo/files/orca/components/editor/PdfViewer');
});

const useAttachmentTextPreview = createAttachmentTextPreviewHook({ useState, useEffect, useCallback });

export function NativeChatTextAttachmentPreview({
  path,
  text,
  sessionId,
  onClose,
  onNotice,
}: {
  path: string;
  text?: string;
  /** The chat whose store holds the file (the engine reads it for that chat); null: no host. */
  sessionId: string | null;
  onClose: () => void;
  onNotice?: (text: string) => void;
}) {
  const read = useMemo(() => createChatAttachmentReader(sessionId, text), [sessionId, text]);
  const { source, revision, busy, error, setError, setBusy, demand, retry } = useAttachmentTextPreview(path, read);
  const name = text === undefined ? chatTextAttachmentName(path) : 'Pasted text';
  const pdf = text === undefined && sessionId !== null && /\.pdf$/i.test(path);
  const dialogRef = useRef<HTMLDivElement>(null);
  const close = useCallback(() => {
    source.dispose();
    onClose();
  }, [onClose, source]);
  const closeRef = useRef(close);
  closeRef.current = close;

  useEffect(() => {
    const opener = document.activeElement;
    dialogRef.current?.focus();
    return () => {
      // Do not reclaim focus from a replacement modal.
      if (opener instanceof HTMLElement && opener.isConnected && document.querySelector('[role="dialog"][aria-modal="true"]') === null) {
        opener.focus({ preventScroll: true });
      }
    };
  }, []);

  // Escape closes the front-most surface (the shared stack); the backdrop's press is below.
  useDismiss(true, () => closeRef.current(), [dialogRef], { outside: false });

  const run = async (action: 'copy' | 'save') => {
    setError('');
    if (source.disposed) {
      return;
    }
    setBusy(true);
    try {
      if (action === 'copy') {
        const content = await source.copyText();
        source.assertCurrent();
        await navigator.clipboard.writeText(content);
        source.assertCurrent();
        onNotice?.('Copied contents');
      } else if (text === undefined && sessionId) {
        const refused = await saveChatFile(sessionId, path, path.split(/[\\/]/).at(-1) || 'attachment.txt');
        if (refused) throw new Error(refused);
      } else {
        const chunks: Uint8Array[] = [];
        for await (const bytes of source.bytes()) {
          chunks.push(new Uint8Array(bytes));
        }
        source.assertCurrent();
        const url = URL.createObjectURL(new Blob(chunks as BlobPart[]));
        try {
          const anchor = document.createElement('a');
          anchor.href = url;
          anchor.download = path.split(/[\\/]/).at(-1) || 'attachment.txt';
          source.assertCurrent();
          anchor.click();
        } finally {
          setTimeout(() => URL.revokeObjectURL(url), 30_000);
        }
      }
    } catch (cause) {
      if (!source.disposed) {
        setError(cause instanceof Error ? cause.message : 'Unable to export attachment. Try again.');
      }
    } finally {
      if (!source.disposed) {
        setBusy(false);
      }
    }
  };

  const copyTooLarge = (source.size ?? 0) > ATTACHMENT_TEXT_COPY_MAX_BYTES;
  return createPortal(
    // React bubbles portal events through the component tree: stop them here, so nothing reaches the pane under it.
    <div
      className="fm-backdrop"
      onClick={(event) => event.stopPropagation()}
      onPointerDown={(event) => {
        event.stopPropagation();
        if (event.target === event.currentTarget) close();
      }}
    >
      <div ref={dialogRef} className="fm-window fm-text-dialog" role="dialog" aria-modal="true" aria-label={name} tabIndex={-1}>
        <SurfaceHead icon={<FileText aria-hidden="true" />} title={name} onClose={close} />
        <div className="fm-text-actions">
          <span className="fm-text-description">
            {source.size === null ? 'Text attachment' : `${source.size.toLocaleString()} bytes`}
          </span>
          <button type="button" className="fm-text-button" disabled={busy || source.size === null || copyTooLarge || pdf} onClick={() => void run('copy')}>
            Copy contents
          </button>
          <button type="button" className="fm-text-button" disabled={busy || (source.size === null && (text !== undefined || !sessionId))} onClick={() => void run('save')}>
            Save file
          </button>
          {busy ? (
            <button type="button" className="fm-text-button fm-text-button--ghost" onClick={close}>
              Cancel
            </button>
          ) : null}
        </div>
        {copyTooLarge && !pdf ? <p className="fm-text-note">Too large to copy</p> : null}
        {/* A PDF that was read isn't text, which its pages say better. */}
        {error && !(pdf && source.size !== null) ? (
          <div role="alert" className="fm-text-error">
            <p>{error}</p>
            <button type="button" className="fm-text-button" disabled={busy} onClick={retry}>
              Retry
            </button>
          </div>
        ) : null}
        {pdf && sessionId ? (
          <div className="fm-text-viewport fm-text-viewport--pages">
            <Suspense fallback={null}><PdfPages src={chatFileUrl(sessionId, path)} filePath={path} /></Suspense>
          </div>
        ) : <AttachmentTextScrollView source={source} revision={revision} demand={demand} />}
      </div>
    </div>,
    document.body,
  );
}
