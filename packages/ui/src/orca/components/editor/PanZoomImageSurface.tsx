// Ported from stablyai/orca @ ccd4592: src/renderer/src/components/editor/PanZoomImageSurface.tsx
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes: Orca's Tailwind classes become the fm-pz-* classes of pan-zoom-image.css (Fire's tokens);
// the cursor is a data attribute there. The behaviour, the sizing (the box is sized, not scaled, so an SVG
// redraws sharply) and the props are Orca's. A finger holds the canvas (finger-hold.css): resting there for a pinch, it
// selects no words around it.
import type React from 'react';
import { FINGER_HOLD } from '../../../finger-hold';
import type { PanZoomSize } from '../../shared/pan-zoom-view';
import type { PanZoomViewport } from './use-pan-zoom-viewport';

/** The click-to-zoom, Alt-drag-to-pan canvas and its positioned image; callers own the controls around it. */
export function PanZoomImageSurface({
  panZoom,
  src,
  alt,
  content,
  className,
  background,
  fallback,
  onLoad,
  onError,
}: {
  panZoom: PanZoomViewport;
  src: string | null;
  alt: string;
  content: PanZoomSize | null;
  className?: string;
  background?: string;
  /** Shown instead of the image while it has no source. */
  fallback?: React.ReactNode;
  onLoad?: React.ReactEventHandler<HTMLImageElement>;
  onError?: React.ReactEventHandler<HTMLImageElement>;
}): React.JSX.Element {
  const { setCanvas, canvasHandlers, cursor, scale, offset } = panZoom;
  return (
    <div
      ref={setCanvas}
      data-testid="pan-zoom-image-canvas"
      data-cursor={src && cursor ? cursor : undefined}
      className={['fm-pz-canvas', className].filter(Boolean).join(' ')}
      style={background ? { backgroundColor: background } : undefined}
      {...FINGER_HOLD}
      {...canvasHandlers}
    >
      {src ? (
        <img
          src={src}
          alt={alt}
          draggable={false}
          onLoad={onLoad}
          onError={onError}
          className="fm-pz-image"
          data-placed={offset ? '' : undefined}
          style={
            content && offset
              ? {
                  // Size the box rather than scale it, so an SVG redraws sharply at every zoom.
                  width: content.width * scale,
                  height: content.height * scale,
                  transform: `translate(${offset.x}px, ${offset.y}px)`,
                }
              : undefined
          }
        />
      ) : (
        <div className="fm-pz-fallback">{fallback}</div>
      )}
    </div>
  );
}
