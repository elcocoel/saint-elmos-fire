// Ported from stablyai/orca @ ccd4592:
//   src/renderer/src/components/native-chat/media/images/NativeChatImageAttachments.tsx
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes:
//   1. The same strip: a wrapping row of 80 px cropped squares, each a button opening Orca's viewer
//      (PanZoomImageDialog, @elmo/ui), labelled "View image: <label>" with Orca's label (alt, "Pasted image",
//      the file's name, "Image"); one shared IntersectionObserver (128 px) loads a square only near the view;
//      while far, loading or failed, the same quiet square holds its place (an image glyph and the label), so
//      scrolling never rewraps the row; a block with no source is a label-only chip.
//   2. The bytes come from the engine's image route (`imageSrc`: a plain URL the browser caches) instead of
//      Orca's local-image lease (useLocalImageSrc and its blob cache, IPC); http(s), data and blob URLs are
//      drawn directly, as Orca draws them.
//   3. Orca's right-click "Copy image" (its chat context menu) is not ported.
//   4. lucide Image becomes Phosphor Image; Orca's Tailwind classes become fm-media-* (native-chat-media.css,
//      Fire's tokens); i18n is English. `onNotice` carries the viewer's Copy as PNG words to the host.
//   5. A picture from the web is a link, never loaded (Orca loads it): ../../../../../web-pictures.ts.
'use client';

import { useEffect, useRef, useState } from 'react';
import { Image as ImageIcon } from '@phosphor-icons/react';
import { PanZoomImageDialog } from '@elmo/ui/orca/components/editor/PanZoomImageDialog';
import { nativeChatImageLabel, type NativeChatImageRefBlock } from './native-chat-image-label';
import { observeTranscriptVisibility } from './native-chat-image-visibility';
import { NativeChatMarkdownLink } from '../../links/NativeChatMarkdownLink';
import { createNativeChatFileHref } from '../../../../shared/native-chat-href-routing';
import { webPicture } from '../../../../../web-pictures';
import '../../../../native-chat-media.css';

/** A block of Orca's message body (`orca.body.blocks`). */
export type NativeChatBlock = Readonly<{ type: string } & Record<string, unknown>>;

/** The image blocks of a message, as Orca's history writes them. */
export function imageRefBlocks(blocks: readonly NativeChatBlock[] | null | undefined): NativeChatImageRefBlock[] {
  const out: NativeChatImageRefBlock[] = [];
  for (const block of blocks ?? []) {
    if (block.type !== 'image-ref') continue;
    const path = typeof block.path === 'string' && block.path ? block.path : undefined;
    const url = typeof block.url === 'string' && block.url.trim() ? block.url.trim() : undefined;
    const alt = typeof block.alt === 'string' ? block.alt : undefined;
    if (path || url) out.push({ type: 'image-ref', ...(path ? { path } : {}), ...(url ? { url } : {}), ...(alt ? { alt } : {}) });
  }
  return out;
}

function renderableImageSource(source: string | undefined): boolean {
  return Boolean(source && /^(?:https?|data|blob):/i.test(source));
}

/** Where a block's bytes come from: an external URL as it is, else the host's route for the path. */
export type ImageSourceOf = (block: NativeChatImageRefBlock) => string | null;

function TranscriptImagePreview({
  block,
  imageSrc,
  onNotice,
}: {
  block: NativeChatImageRefBlock;
  imageSrc: ImageSourceOf | null;
  onNotice?: (text: string) => void;
}): React.JSX.Element {
  const [open, setOpen] = useState(false);
  const [near, setNear] = useState(false);
  const [thumbnailErrorSrc, setThumbnailErrorSrc] = useState<string | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const source = block.url?.trim() || block.path;
  const external = renderableImageSource(source);
  const leaseActive = near || open;
  const resolved = external ? source ?? null : imageSrc ? imageSrc(block) : null;
  const displaySrc = leaseActive ? resolved : null;
  const label = nativeChatImageLabel(block);
  const fallback = (
    <div className="fm-media-chip" title={label}>
      <ImageIcon className="fm-media-chip-icon" aria-hidden />
      <span className="fm-media-truncate">{label}</span>
    </div>
  );

  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    return observeTranscriptVisibility(element, (nextNear) => {
      if (nextNear) setThumbnailErrorSrc(null); // one that failed is asked for again when it comes back into view
      setNear(nextNear);
    });
  }, []);

  const previewable = Boolean(source) && resolved !== null;
  const showPreview = previewable && leaseActive && Boolean(displaySrc) && displaySrc !== thumbnailErrorSrc;

  if (!previewable) {
    return <div ref={ref}>{fallback}</div>;
  }
  // Offscreen or loading keeps the thumbnail's square so scrolling never rewraps the row.
  if (!showPreview) {
    return (
      <div ref={ref} className="fm-media-square fm-media-placeholder" title={label}>
        <ImageIcon className="fm-media-placeholder-icon" aria-hidden />
        <span className="fm-media-truncate">{label}</span>
      </div>
    );
  }
  return (
    <div ref={ref} className="fm-media-square fm-media-slot">
      <button
        type="button"
        aria-label={`View image: ${label}`}
        title={label}
        onClick={() => setOpen(true)}
        className="fm-media-thumb"
      >
        <img
          src={displaySrc ?? undefined}
          alt={label}
          loading="lazy"
          onError={() => setThumbnailErrorSrc(displaySrc ?? null)}
          className="fm-media-thumb-image"
        />
      </button>
      <PanZoomImageDialog
        open={open}
        onOpenChange={setOpen}
        src={displaySrc}
        title={label}
        showTitle
        fallback={fallback}
        onNotice={onNotice}
      />
    </div>
  );
}

export function NativeChatImageAttachments({
  blocks,
  imageSrc,
  onNotice,
  className,
}: {
  blocks: readonly NativeChatBlock[] | readonly NativeChatImageRefBlock[] | null | undefined;
  /** Null: no host can read this chat's images, so each is a label-only chip (Orca's `enablePreview` off). */
  imageSrc: ImageSourceOf | null;
  onNotice?: (text: string) => void;
  className?: string;
}): React.JSX.Element | null {
  const images = imageRefBlocks(blocks as readonly NativeChatBlock[]);
  if (images.length === 0) return null;
  const imageKeyCounts = new Map<string, number>();
  return (
    <div className={['fm-media-strip', className].filter(Boolean).join(' ')} data-image-strip="">
      {images.map((image) => {
        const label = image.alt ?? image.path ?? image.url ?? 'Image';
        const imageKeyBase = `${label}-${image.url ?? ''}-${image.path ?? ''}`;
        const occurrence = imageKeyCounts.get(imageKeyBase) ?? 0;
        imageKeyCounts.set(imageKeyBase, occurrence + 1);
        const key = `${imageKeyBase}-${occurrence}`;
        const source = webPicture(image.url) ? image.url! : image.path ?? '';
        const web = webPicture(source);
        if (web) {
          // A path as it is on disk (`\\host\a.png`) is a file's link, not a web address.
          const href = /^[\\/]{2}/.test(source) ? createNativeChatFileHref(source, 'literal') : web.href;
          return <NativeChatMarkdownLink key={key} href={href}>{image.alt?.trim() || web.site}</NativeChatMarkdownLink>;
        }
        return <TranscriptImagePreview key={key} block={image} imageSrc={imageSrc} onNotice={onNotice} />;
      })}
    </div>
  );
}
