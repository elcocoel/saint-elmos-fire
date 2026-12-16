// Ported from stablyai/orca @ ccd4592: src/renderer/src/components/editor/ImageViewer.tsx (the pane's viewer:
// FilledImage, its failure and loading states)
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes:
//   1. The image is the engine's URL for the file (Orca: an orca-media URL or base64); a PDF is its own surface
//      (FileViewer picks PdfViewer), so this draws images only. An SVG is drawn by the image element from that URL
//      (the engine sends it sandboxed), in place of Orca's object URL of its markup.
//   2. Fit, click to zoom to actual size, Alt-drag to pan, pinch: Orca's pan/zoom pieces, already ported into @elmo/ui
//     . Orca's app-menu zoom commands are left out: in Fire ⌘+ / ⌘- stay the browser's.
//   3. The toolbar in our tokens (fm-file-* in ../../../files.css); Phosphor for lucide; English words. The intrinsic
//      (diff) layout is left out with the diffs (F13).
import { type JSX, type SyntheticEvent, useMemo, useState } from 'react'
import { ArrowCounterClockwise, Image as ImageIcon, MagnifyingGlassMinus, MagnifyingGlassPlus } from '@phosphor-icons/react'
import { IMAGE_VIEWER_ZOOM_STEP } from '@elmo/ui/orca/components/editor/image-viewer-zoom'
import { PanZoomImageSurface } from '@elmo/ui/orca/components/editor/PanZoomImageSurface'
import { usePanZoomViewport } from '@elmo/ui/orca/components/editor/use-pan-zoom-viewport'
import type { PanZoomSize } from '@elmo/ui/orca/shared/pan-zoom-view'
import '@elmo/ui/orca/components/editor/pan-zoom-image.css'

type ImageViewerProps = {
  src: string
  /** The file's size, for the toolbar. */
  byteSize?: number
  filePath: string
  mimeType?: string
}

export function formatByteSize(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

export default function ImageViewer({ src, byteSize, filePath, mimeType }: ImageViewerProps): JSX.Element {
  const [loaded, setLoaded] = useState<{ key: string; size: PanZoomSize } | null>(null)
  const [failedSrc, setFailedSrc] = useState<string | null>(null)
  const filename = useMemo(() => filePath.split(/[/\\]/).pop() || filePath, [filePath])
  // A changed file changes only the URL's version; keep the size, and with it the zoom, across it.
  const loadedKey = src.split('&v=')[0]!
  const imageSize = loaded && loaded.key === loadedKey ? loaded.size : null
  if (failedSrc === src) {
    return (
      <div className="fm-file-empty" role="alert">
        <ImageIcon aria-hidden className="fm-file-empty-icon" />
        <div>Failed to load file preview</div>
        <div className="fm-file-empty-detail">{filename}</div>
      </div>
    )
  }
  const onLoad = (event: SyntheticEvent<HTMLImageElement>): void => {
    const { naturalWidth: width, naturalHeight: height } = event.currentTarget
    if (width > 0 && height > 0) {
      setLoaded({ key: loadedKey, size: { width, height } })
    }
    setFailedSrc(null)
  }
  return (
    <FilledImage
      previewSrc={src}
      filename={filename}
      imageSize={imageSize}
      isVector={mimeType === 'image/svg+xml'}
      estimatedSize={byteSize === undefined ? '' : formatByteSize(byteSize)}
      onLoad={onLoad}
      onError={() => setFailedSrc(src)}
    />
  )
}

/** The pane's viewer: fit, click to zoom to actual size, and Alt-drag to pan. */
function FilledImage({
  previewSrc,
  filename,
  imageSize,
  isVector,
  estimatedSize,
  onLoad,
  onError
}: {
  previewSrc: string
  filename: string
  imageSize: PanZoomSize | null
  isVector: boolean
  estimatedSize: string
  onLoad: (event: SyntheticEvent<HTMLImageElement>) => void
  onError: () => void
}): JSX.Element {
  const panZoom = usePanZoomViewport({ content: imageSize, upscale: isVector, contain: true })
  const zoomPercent = Math.round(panZoom.scale * 100)
  return (
    <div className="fm-file-image" data-file-image="">
      <div className="fm-file-image-stage">
        <PanZoomImageSurface
          panZoom={panZoom}
          src={previewSrc}
          alt={filename}
          content={imageSize}
          className="fm-file-image-canvas"
          onLoad={onLoad}
          onError={onError}
        />
      </div>
      <div className="fm-file-toolbar">
        <div className="fm-file-toolbar-group">
          <button type="button" className="fm-file-tool" onClick={() => panZoom.zoomBy(1 / IMAGE_VIEWER_ZOOM_STEP)} disabled={!panZoom.canZoomOut} title="Zoom out" aria-label="Zoom out">
            <MagnifyingGlassMinus aria-hidden />
          </button>
          <button type="button" className="fm-file-tool" onClick={panZoom.fit} disabled={panZoom.isFitted} title="Fit to view" aria-label="Fit to view">
            <ArrowCounterClockwise aria-hidden />
          </button>
          <button type="button" className="fm-file-tool" onClick={() => panZoom.zoomBy(IMAGE_VIEWER_ZOOM_STEP)} disabled={!panZoom.canZoomIn} title="Zoom in" aria-label="Zoom in">
            <MagnifyingGlassPlus aria-hidden />
          </button>
          <button type="button" className="fm-file-tool fm-file-toolbar-figure" onClick={panZoom.showActualSize} disabled={!imageSize || zoomPercent === 100} title="Actual size">
            {imageSize ? `${zoomPercent}%` : '—'}
          </button>
        </div>
        <span className="fm-file-toolbar-name" title={filename}>
          {filename}
        </span>
        {imageSize ? (
          <span>
            {Math.round(imageSize.width)} x {Math.round(imageSize.height)}
          </span>
        ) : null}
        <span>{estimatedSize}</span>
      </div>
    </div>
  )
}
