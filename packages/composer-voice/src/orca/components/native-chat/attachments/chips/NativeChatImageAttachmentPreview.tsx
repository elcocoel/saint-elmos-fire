// Ported from stablyai/orca @ ccd4592:
//   src/renderer/src/components/native-chat/attachments/chips/NativeChatImageAttachmentPreview.tsx
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes:
//   1. The same chips: 56 px squares, the image cropped, the × in the corner ("Remove attachment"), the pending chip
//      dimmed with a spinner ("Uploading {name}…" / "Saving pasted image…"), a FileText chip for a file that isn't an
//      image, the dashed unavailable chip, and a click opening Orca's viewer.
//   2. A stored image is read back through the engine's image route (Orca: useLocalImageSrc and its IPC); the
//      clipboard preview (a blob URL) shows while the upload runs.
//   3. A settled file that isn't an image stays a chip (FileText and its name) until Orca's pills come (plan A10);
//      no `#N` badge before then. Orca's right-click copy is not ported.
//      A press on it opens the file (Orca: only a pasted text's).
//   4. lucide becomes Phosphor (X, Image, ImageBroken for ImageOff, FileText, CircleNotch for LoadingSpinner);
//      Tailwind becomes fm-chip-* (native-chat-attachment-chips.css, Fire's tokens); i18n is English.
//   5. A pending chip may carry its own words (`pendingLabel`): "Converting <name>…" while
//      the engine converts a file the agent can't see.
//   6. A file that failed to upload keeps the dashed chip, with Retry where the hint is.
'use client';

import { useState } from 'react';
import { CircleNotch, Copy, FileText, Image as ImageIcon, ImageBroken, X } from '@phosphor-icons/react';
import { ChatMenu } from '@elmo/chat-lifecycle/ChatMenu';
import { FINGER_HOLD } from '@elmo/ui/finger-hold';
import { imageClipboardPngDataUrl } from '@elmo/ui/orca/components/editor/image-png-export';
import { clipboardImageCopyErrorDescription, imageCopyFailedMessage, writeClipboardPng } from '@elmo/ui/orca/lib/clipboard-image-copy';
import { PanZoomImageDialog } from '@elmo/ui/orca/components/editor/PanZoomImageDialog';
import { attachmentLabel, isImageDropPath, isNativeChatPastedImagePath, type NativeChatComposerImageAttachment } from './native-chat-image-attachment';
import './native-chat-attachment-chips.css';

type Props = {
  attachment: NativeChatComposerImageAttachment;
  /** A stored file's bytes, read back through the engine (null: show no thumbnail). */
  srcOf: (path: string) => string | null;
  onRemove: (id: string) => void;
  /** Retry on a failed upload. */
  onRetry?: (id: string) => void;
  onNotice?: (text: string) => void;
  copyImage?: boolean;
  onOpenText?: (path: string) => void;
};

export function NativeChatImageAttachmentPreview({ attachment, srcOf, onRemove, onRetry, onNotice, copyImage, onOpenText }: Props): React.JSX.Element {
  if (attachment.failed) {
    return <NativeChatFailedUploadChip attachment={attachment} onRemove={onRemove} onRetry={onRetry} />;
  }
  if (attachment.unavailableName !== undefined) {
    return <NativeChatUnavailableImageChip id={attachment.id} name={attachment.unavailableName} onRemove={onRemove} />;
  }
  return <NativeChatImageThumbnail attachment={attachment} srcOf={srcOf} onRemove={onRemove} onNotice={onNotice} copyImage={copyImage} onOpenText={onOpenText} />;
}

function RemoveAttachmentButton({ onRemove }: { onRemove: () => void }): React.JSX.Element {
  return (
    <button type="button" onClick={onRemove} aria-label="Remove attachment" className="fm-chip-remove">
      <X aria-hidden />
    </button>
  );
}

/** Missing files can be reattached; a new paste cannot recover a missing pasted image, so offer removal only. */
function NativeChatUnavailableImageChip({ id, name, onRemove }: { id: string; name: string; onRemove: (id: string) => void }): React.JSX.Element {
  const pasted = isNativeChatPastedImagePath(name);
  const label = attachmentLabel(name);
  const explanation = pasted
    ? "This pasted image couldn't be brought back with this draft. Remove it, and paste it again if you still need it."
    : `${label} couldn't be brought back with this draft. Attach it again or remove it.`;
  const hint = pasted ? 'Not kept' : 'Attach again';
  return (
    <div className="fm-chip fm-chip--unavailable">
      <div role="img" aria-label={explanation} title={explanation} className="fm-chip-unavailable">
        <ImageBroken className="fm-chip-glyph" aria-hidden />
        <div className="fm-chip-unavailable-words">
          <span className="fm-chip-truncate fm-chip-name">{label}</span>
          <span className="fm-chip-truncate fm-chip-hint">{hint}</span>
        </div>
      </div>
      <RemoveAttachmentButton onRemove={() => onRemove(id)} />
    </div>
  );
}

/** The upload failed: the file is still here, to upload again or remove. */
function NativeChatFailedUploadChip({ attachment, onRemove, onRetry }: Pick<Props, 'attachment' | 'onRemove' | 'onRetry'>): React.JSX.Element {
  const label = attachmentLabel(attachment.pendingName ?? attachment.name ?? attachment.path);
  return (
    <div className="fm-chip fm-chip--unavailable">
      <div role="group" aria-label={`${label} didn't upload`} title={`${label} didn't upload`} className="fm-chip-unavailable">
        <ImageBroken className="fm-chip-glyph" aria-hidden />
        <div className="fm-chip-unavailable-words">
          <span className="fm-chip-truncate fm-chip-name">{label}</span>
          <span className="fm-chip-truncate fm-chip-hint">
            Failed · <button type="button" className="fm-chip-retry" aria-label={`Retry ${label}`} onClick={() => onRetry?.(attachment.id)}>Retry</button>
          </span>
        </div>
      </div>
      <RemoveAttachmentButton onRemove={() => onRemove(attachment.id)} />
    </div>
  );
}

function NativeChatImageThumbnail({ attachment, srcOf, onRemove, onNotice, copyImage, onOpenText }: Props): React.JSX.Element {
  const [isOpen, setIsOpen] = useState(false);
  const [copyMenu, setCopyMenu] = useState<{ x: number; y: number; width: number; height: number } | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const isPending = attachment.pending === true;
  const fileName = attachment.pendingName ?? attachment.name ?? attachment.path;
  const isFile = !isImageDropPath(fileName) && !(isPending && !attachment.pendingName);
  const storedSrc = !isPending && !isFile && attachment.path ? srcOf(attachment.path) : null;
  // The immediate clipboard preview for the thumbnail; the stored file for full-size viewing.
  const thumbnailSrc = attachment.previewUrl ?? (storedSrc !== failed ? storedSrc : null);
  const fullSizeSrc = storedSrc ?? attachment.previewUrl ?? null;
  const pendingLabel = attachment.pendingLabel ?? (attachment.pendingName ? `Uploading ${attachment.pendingName}…` : 'Saving pasted image…');
  const label = isPending ? (attachment.pendingName ?? pendingLabel) : attachmentLabel(fileName);
  const KindIcon = isFile ? FileText : ImageIcon;
  const textPreview = onOpenText && !isPending && isFile && !!attachment.path;
  const copy = async (size: { width: number; height: number }) => {
    if (!storedSrc) return;
    try {
      await writeClipboardPng(imageClipboardPngDataUrl(storedSrc, size, null));
      onNotice?.('Copied image');
    } catch (error) {
      const detail = clipboardImageCopyErrorDescription(error);
      onNotice?.(detail ?? imageCopyFailedMessage());
    }
  };

  return (
    <>
      <div className="fm-chip">
        <button
          type="button"
          aria-label={isPending ? pendingLabel : isFile ? label : `View image: ${label}`}
          aria-busy={isPending}
          title={label}
          onClick={() => {
            if (textPreview) onOpenText(attachment.path);
            else if (!isFile) setIsOpen(true);
          }}
          {...FINGER_HOLD}
          onContextMenu={copyImage && storedSrc ? (event) => {
            const image = event.currentTarget.querySelector('img');
            if (!image?.naturalWidth || !image.naturalHeight) return;
            event.preventDefault();
            event.stopPropagation();
            const rect = event.currentTarget.getBoundingClientRect();
            setCopyMenu({
              x: event.clientX || rect.left, y: event.clientY || rect.bottom,
              width: image.naturalWidth, height: image.naturalHeight,
            });
          } : undefined}
          className="fm-chip-thumb"
          data-file={isFile ? '' : undefined}
          data-text-preview={textPreview ? '' : undefined}
        >
          {thumbnailSrc && !isFile ? (
            <img src={thumbnailSrc} alt={label} className="fm-chip-image" data-pending={isPending ? '' : undefined}
              onError={() => setFailed(thumbnailSrc)} />
          ) : isPending ? (
            <span className="fm-chip-stack">
              <CircleNotch className="fm-chip-spinner" aria-hidden />
              {attachment.pendingName ? <span className="fm-chip-truncate fm-chip-caption">{attachment.pendingName}</span> : null}
            </span>
          ) : isFile ? (
            <span className="fm-chip-stack">
              <KindIcon className="fm-chip-kind" aria-hidden />
              <span className="fm-chip-truncate fm-chip-caption">{label}</span>
            </span>
          ) : (
            <KindIcon className="fm-chip-kind" aria-hidden />
          )}
        </button>
        {isPending && thumbnailSrc ? (
          <span className="fm-chip-progress" aria-hidden>
            <CircleNotch className="fm-chip-spinner fm-chip-spinner--small" />
          </span>
        ) : null}
        <RemoveAttachmentButton onRemove={() => onRemove(attachment.id)} />
      </div>
      {copyMenu && copyImage && storedSrc ? (
        <ChatMenu at={copyMenu} onClose={() => setCopyMenu(null)}
          items={[{ key: 'copy-image', label: 'Copy image', icon: <Copy />, onSelect: () => void copy(copyMenu) }]} />
      ) : null}
      {!isFile ? (
        <PanZoomImageDialog
          open={isOpen}
          onOpenChange={setIsOpen}
          src={fullSizeSrc}
          title={label}
          showTitle
          onNotice={onNotice}
          fallback={
            <div className="fm-chip-viewer-fallback">
              {isPending ? (<><CircleNotch className="fm-chip-spinner" aria-hidden />{pendingLabel}</>) : (<><ImageIcon aria-hidden />Preview unavailable</>)}
            </div>
          }
        />
      ) : null}
    </>
  );
}
