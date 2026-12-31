// Ported from stablyai/orca @ ccd4592: src/renderer/src/components/editor/PdfViewer.tsx
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes:
//   1. The bytes come from the engine's URL for the file, read by range (./pdf-document-loader.ts).
//   2. The zoom choice lasts as long as the tab (Orca keeps it per file in storage, with the scroll position).
//   3. The find shortcut is ⌘F / Ctrl+F while focus is inside the viewer (Orca: its keybinding, owned by the
//      focused editor); Orca's zoom commands from the app menu have no counterpart here (the buttons and the pinch do).
//   4. The toolbar and the error in our tokens (fm-file-* in ../../../files.css); Phosphor for lucide; English words.
//      pdf.js's own page look (pdf_viewer.css) is pdf.js's; the area behind the pages is our recessed surface.
import { clickKey, getShortcutState, keyHint, shortcutLabel, shortcutsEnabled, subscribeToShortcuts } from '@elmo/ui/shortcuts'
import { useScopedCommands } from '@elmo/surface/keys'
import { ok } from '@elmo/surface/command-kit'
import { type JSX, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { ArrowCounterClockwise, FilePdf, MagnifyingGlass, MagnifyingGlassMinus, MagnifyingGlassPlus } from '@phosphor-icons/react'
import * as pdfjsLib from 'pdfjs-dist'
import type { EventBus, PDFFindController, PDFViewer as PdfJsViewer } from 'pdfjs-dist/web/pdf_viewer.mjs'
import 'pdfjs-dist/web/pdf_viewer.css'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import PdfFind from './PdfFind'
import { createPdfDocumentLoader, type PdfDocumentLoader } from './pdf-document-loader'
import { createPdfViewerSession } from './pdf-viewer-session'
import { applyPdfScalePreference, stepPdfScalePreference, type PdfScalePreference } from './pdf-scale-preference'

pdfjsLib.GlobalWorkerOptions.workerSrc = workerUrl

const MIN_SCALE = 0.25
const MAX_SCALE = 5
const SCALE_STEP = 1.25
const SCALE_BOUNDS = { min: MIN_SCALE, max: MAX_SCALE, step: SCALE_STEP }

type PdfViewerProps = {
  /** The engine's URL for the file's bytes (answers Range). */
  src: string
  filePath: string
}

export default function PdfViewer(props: PdfViewerProps): JSX.Element {
  return <PdfDocumentViewer key={props.filePath} {...props} />
}

function PdfDocumentViewer({ src, filePath }: PdfViewerProps): JSX.Element {
  const rootRef = useRef<HTMLDivElement>(null)
  const containerRef = useRef<HTMLDivElement>(null)
  const viewerDivRef = useRef<HTMLDivElement>(null)
  const loaderRef = useRef<PdfDocumentLoader | null>(null)
  const [pdfError, setPdfError] = useState<string | null>(null)
  const [findOpen, setFindOpen] = useState(false)
  useSyncExternalStore(subscribeToShortcuts, getShortcutState)
  const findShortcut = shortcutsEnabled ? shortcutLabel('editor.find') : keyHint(clickKey() === '⌘' ? '⌘F' : 'Ctrl+F')
  const [scale, setScale] = useState(1)
  const eventBusRef = useRef<InstanceType<typeof EventBus> | null>(null)
  const findControllerRef = useRef<InstanceType<typeof PDFFindController> | null>(null)
  const pdfViewerRef = useRef<InstanceType<typeof PdfJsViewer> | null>(null)
  // Retain zoom through viewer rebuilds (a reload after the file changed on disk).
  const scalePreferenceRef = useRef<PdfScalePreference>('page-width')
  const filename = useMemo(() => filePath.split(/[/\\]/).pop() || filePath, [filePath])
  const recordScalePreference = useCallback((preference: PdfScalePreference) => {
    scalePreferenceRef.current = preference
  }, [])

  useEffect(() => {
    const container = containerRef.current
    const viewerDiv = viewerDivRef.current
    if (!container || !viewerDiv) {
      return
    }
    setPdfError(null)
    const loader = createPdfDocumentLoader({
      onError: setPdfError,
      display: (doc) => {
        const session = createPdfViewerSession({
          container,
          viewerDiv,
          doc,
          getScalePreference: () => scalePreferenceRef.current,
          scaleBounds: SCALE_BOUNDS,
          onScaleChanging: setScale,
          onWheelZoom: recordScalePreference
        })
        eventBusRef.current = session.eventBus
        findControllerRef.current = session.findController
        pdfViewerRef.current = session.viewer
        return () => {
          try {
            session.dispose()
          } finally {
            eventBusRef.current = null
            findControllerRef.current = null
            pdfViewerRef.current = null
            setFindOpen(false)
          }
        }
      }
    })
    loaderRef.current = loader
    return () => {
      loaderRef.current = null
      loader.dispose()
    }
  }, [filePath, recordScalePreference])

  useEffect(() => {
    loaderRef.current?.load({ url: src })
  }, [src])

  const closeFindBar = useCallback(() => {
    eventBusRef.current?.dispatch('findbarclose', { source: null })
    setFindOpen(false)
  }, [])
  const stepZoom = useCallback(
    (direction: 'in' | 'out') => {
      const viewer = pdfViewerRef.current
      if (!viewer) {
        return
      }
      const next = stepPdfScalePreference(viewer.currentScale, direction, SCALE_BOUNDS)
      viewer.currentScale = next.scale
      recordScalePreference(next.preference)
    },
    [recordScalePreference]
  )
  const zoomReset = useCallback(() => {
    const viewer = pdfViewerRef.current
    if (!viewer) {
      return
    }
    applyPdfScalePreference(viewer, 'page-width', SCALE_BOUNDS)
    recordScalePreference('page-width')
  }, [recordScalePreference])

  // ⌘F inside the viewer opens Orca's find bar (Orca: usePdfViewerFindShortcut): editor.find, answered by this viewer
  // while it holds the key (the window as data).
  useScopedCommands('PDF', rootRef, {
    'editor.find': { description: 'Open the file’s find bar (Find in File).', run: () => {
      setFindOpen(true)
      return ok({ said: 'The find bar is open.' })
    } },
  })

  const zoomPercent = Math.round(scale * 100)
  return (
    <div ref={rootRef} className="fm-file-pdf" data-file-pdf="" tabIndex={-1}>
      <div className="fm-file-pdf-stage">
        <PdfFind isOpen={findOpen} onClose={closeFindBar} eventBusRef={eventBusRef} />
        {/* PDFViewer needs absolute positioning; isolate pdf.js DOM from Preflight with all:revert, then apply layout on the inner container. */}
        <div style={{ all: 'revert' }}>
          <div ref={containerRef} className="fm-file-pdf-scroll">
            <div ref={viewerDivRef} className="pdfViewer" />
          </div>
        </div>
        {pdfError ? (
          <div role="alert" className="fm-file-empty">
            <FilePdf aria-hidden className="fm-file-empty-icon" />
            <div>{pdfError}</div>
            <div className="fm-file-empty-detail">{filename}</div>
          </div>
        ) : null}
      </div>
      <div className="fm-file-toolbar">
        <div className="fm-file-toolbar-group">
          <button type="button" className="fm-file-tool" onClick={() => stepZoom('out')} disabled={scale <= MIN_SCALE} title="Zoom out" aria-label="Zoom out">
            <MagnifyingGlassMinus aria-hidden />
          </button>
          <button type="button" className="fm-file-tool" onClick={zoomReset} title="Fit to width" aria-label="Fit to width">
            <ArrowCounterClockwise aria-hidden />
          </button>
          <button type="button" className="fm-file-tool" onClick={() => stepZoom('in')} disabled={scale >= MAX_SCALE} title="Zoom in" aria-label="Zoom in">
            <MagnifyingGlassPlus aria-hidden />
          </button>
          <span className="fm-file-toolbar-figure">{zoomPercent}%</span>
        </div>
        <button type="button" className="fm-file-tool" onClick={() => setFindOpen(true)} title={findShortcut ? `Find in PDF (${findShortcut})` : 'Find in PDF'} aria-label="Find in PDF">
          <MagnifyingGlass aria-hidden />
        </button>
        <span className="fm-file-toolbar-name" title={filename}>
          {filename}
        </span>
        <span>PDF preview</span>
      </div>
    </div>
  )
}
