// Ported from stablyai/orca @ ccd4592: src/renderer/src/components/editor/PanZoomImageDialog.tsx
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes:
//   1. The same viewer: 90% of the window, the canvas filling it (fit, wheel and pinch zoom at the cursor, a
//      plain wheel pans, a click flips fit and actual size, Alt-drag pans), the corner title, the toolbar Zoom
//      out, Zoom in, Fit to screen, Copy as PNG, Close, and Cmd/Ctrl + / - / 0. Each opening starts fitted.
//   2. A real modal of our own instead of Radix Dialog (as the hand-off dialog port): a portal on <body>,
//      aria-modal, Escape and the backdrop close it, focus goes to the dialog and back to the opener (unless
//      another modal took over), and Fire's push-to-talk leaves Space alone while it is open.
//   3. Radix Tooltip becomes the button's `title`; lucide becomes Phosphor (MagnifyingGlassMinus/Plus,
//      CornersOut for Maximize, Copy, X); the zustand modal check reads the DOM; i18n is English.
//   4. Copy as PNG writes through the browser's clipboard (lib/clipboard-image-copy.ts); its two words ("Copied as
//      PNG", "Could not copy image" and why) go to the host's one-line notice (`onNotice`: the floor's lifecycle
//      toast) instead of sonner.
//   5. Drawn in Fire's tokens (pan-zoom-image.css); the whole viewer keeps clear of a folding phone's clock and camera.
'use client';

import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useDismiss } from '../../../dismiss';
import { Copy, CornersOut, ImageSquare, MagnifyingGlassMinus, MagnifyingGlassPlus } from '@phosphor-icons/react';
import { SurfaceHead } from '../../../SurfaceHead';
import {
  clipboardImageCopyErrorDescription,
  imageCopiedMessage,
  imageCopyFailedMessage,
  writeClipboardPng,
} from '../../lib/clipboard-image-copy';
import { IMAGE_VIEWER_ZOOM_STEP } from './image-viewer-zoom';
import { imageClipboardPngDataUrl } from './image-png-export';
import type { PanZoomSize } from '../../shared/pan-zoom-view';
import { PanZoomImageSurface } from './PanZoomImageSurface';
import { usePanZoomViewport } from './use-pan-zoom-viewport';
import { useViewerZoomCommands } from './use-viewer-zoom-commands';
import './pan-zoom-image.css';

export type PanZoomImageDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  src: string | null | undefined;
  /** For an image with no intrinsic size, like an SVG sized only by its viewBox; read on load otherwise. */
  size?: PanZoomSize | null;
  title: string;
  /** Shows the title in the corner; otherwise only screen readers hear it. */
  showTitle?: boolean;
  background?: string;
  /** Shown instead of the image while it has no source or after it fails to load. */
  fallback?: React.ReactNode;
  toolbarActions?: React.ReactNode;
  /** The host's one-line notice, for Copy as PNG's outcome (Orca: a toast). */
  onNotice?: (text: string) => void;
};

async function copyImageAsPng(
  src: string,
  size: PanZoomSize,
  background: string | undefined,
  onNotice: ((text: string) => void) | undefined,
): Promise<void> {
  try {
    await writeClipboardPng(imageClipboardPngDataUrl(src, size, background ?? null));
    onNotice?.(imageCopiedMessage());
  } catch (error) {
    const why = clipboardImageCopyErrorDescription(error);
    onNotice?.(why ? `${imageCopyFailedMessage()}. ${why}` : imageCopyFailedMessage());
  }
}

function ToolbarButton({
  label,
  children,
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & { label: string }): React.JSX.Element {
  return (
    <button type="button" className="fm-pz-tool" aria-label={label} title={label} {...props}>
      {children}
    </button>
  );
}

export function PanZoomImageDialog({
  open,
  onOpenChange,
  src,
  size,
  title,
  showTitle = false,
  background,
  fallback,
  toolbarActions,
  onNotice,
}: PanZoomImageDialogProps): React.JSX.Element | null {
  const dialogRef = useRef<HTMLDivElement>(null);
  const openerRef = useRef<Element | null>(null);

  useEffect(() => {
    if (!open) return;
    // Dialogs without triggers need an explicit opener for focus restoration.
    openerRef.current = document.activeElement;
    dialogRef.current?.focus();
    return () => {
      const opener = openerRef.current;
      // Do not reclaim focus from a replacement modal.
      if (
        opener instanceof HTMLElement &&
        opener.isConnected &&
        document.querySelector('[role="dialog"][aria-modal="true"]') === null
      ) {
        opener.focus({ preventScroll: true });
      }
    };
  }, [open]);
  // Escape closes the front-most surface (the shared stack); the backdrop's press is below.
  useDismiss(open, () => onOpenChange(false), [dialogRef], { outside: false });

  if (!open) return null;
  return createPortal(
    // React bubbles portal events through the component tree: stop them here, so nothing in the viewer
    // reaches the pane under it.
    <div
      className="fm-backdrop fm-pz-backdrop"
      onClick={(event) => event.stopPropagation()}
      onPointerDown={(event) => {
        event.stopPropagation();
        if (event.target === event.currentTarget) onOpenChange(false);
      }}
    >
      <div ref={dialogRef} className="fm-pz-dialog" role="dialog" aria-modal="true" aria-label={title} tabIndex={-1}>
        <SurfaceHead icon={<ImageSquare aria-hidden="true" />} title={title} onClose={() => onOpenChange(false)} />
        <div className="fm-pz-stage">
        {/* Mount with the dialog so each opening starts fitted. */}
        <PanZoomImageCanvas
          src={src}
          size={size}
          title={title}
          showTitle={false}
          background={background}
          fallback={fallback}
          toolbarActions={toolbarActions}
          onNotice={onNotice}
          onClose={() => onOpenChange(false)}
        />
        </div>
      </div>
    </div>,
    document.body,
  );
}

function PanZoomImageCanvas({
  src,
  size,
  title,
  showTitle,
  background,
  fallback,
  toolbarActions,
  onNotice,
  onClose,
}: Pick<
  PanZoomImageDialogProps,
  'src' | 'size' | 'title' | 'showTitle' | 'background' | 'fallback' | 'toolbarActions' | 'onNotice'
> & { onClose: () => void }): React.JSX.Element {
  const [loaded, setLoaded] = useState<{ src: string; size: PanZoomSize } | null>(null);
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const imageSrc = src && src !== failedSrc ? src : null;
  const content = size ?? (loaded && loaded.src === imageSrc ? loaded.size : null);
  const panZoom = usePanZoomViewport({ content });
  useViewerZoomCommands(panZoom, 'popup');

  return (
    <>
      {/* Anchor to the dialog's edges so padding cannot frame the canvas. */}
      <PanZoomImageSurface
        panZoom={panZoom}
        src={imageSrc}
        alt={title}
        content={content}
        className="fm-pz-canvas--dialog"
        background={background}
        fallback={fallback}
        onLoad={(event) => {
          const { naturalWidth: width, naturalHeight: height } = event.currentTarget;
          if (imageSrc && width > 0 && height > 0) {
            setLoaded({ src: imageSrc, size: { width, height } });
          }
        }}
        onError={() => setFailedSrc(imageSrc)}
      />
      <div className="fm-pz-chrome">
        {showTitle ? (
          <span aria-hidden className="fm-pz-title">
            {title}
          </span>
        ) : null}
        <div className="fm-pz-toolbar">
          <ToolbarButton label="Zoom out" disabled={!panZoom.canZoomOut} onClick={() => panZoom.zoomBy(1 / IMAGE_VIEWER_ZOOM_STEP)}>
            <MagnifyingGlassMinus />
          </ToolbarButton>
          <ToolbarButton label="Zoom in" disabled={!panZoom.canZoomIn} onClick={() => panZoom.zoomBy(IMAGE_VIEWER_ZOOM_STEP)}>
            <MagnifyingGlassPlus />
          </ToolbarButton>
          <ToolbarButton label="Fit to screen" disabled={panZoom.isFitted} onClick={panZoom.fit}>
            <CornersOut />
          </ToolbarButton>
          <ToolbarButton
            label="Copy as PNG"
            disabled={!imageSrc || !content}
            onClick={() => imageSrc && content && void copyImageAsPng(imageSrc, content, background, onNotice)}
          >
            <Copy />
          </ToolbarButton>
          {toolbarActions}
        </div>
      </div>
    </>
  );
}
