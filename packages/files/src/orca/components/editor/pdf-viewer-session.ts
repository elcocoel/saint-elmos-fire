// Ported from stablyai/orca @ ccd4592: src/renderer/src/components/editor/pdf-viewer-session.ts
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes: Orca's per-file scroll memory (pdf-view-position, the scroll cache and its
// restore on pages loaded) is left out: one viewer per tab, kept while the tab lives. The rest is Orca's code as it is:
// the pdf.js viewer with its link and find services, the pinch / ctrl-wheel zoom anchored at the pointer, the scale
// preference applied once the page views exist, and page-width refits when the pane is resized.
import type * as pdfjsLib from 'pdfjs-dist'
import { EventBus, PDFFindController, PDFLinkService, PDFViewer as PdfJsViewer } from 'pdfjs-dist/web/pdf_viewer.mjs'
import { applyPdfScalePreference, zoomPdfViewerWithWheel, type PdfScalePreference } from './pdf-scale-preference'

const PAGE_WIDTH_REFIT_SETTLE_MS = 150

export function createPdfViewerSession({
  container,
  viewerDiv,
  doc,
  getScalePreference,
  scaleBounds,
  onScaleChanging,
  onWheelZoom
}: {
  container: HTMLDivElement
  viewerDiv: HTMLDivElement
  doc: pdfjsLib.PDFDocumentProxy
  getScalePreference: () => PdfScalePreference
  scaleBounds: { min: number; max: number }
  onScaleChanging: (scale: number) => void
  onWheelZoom: (scale: PdfScalePreference) => void
}): {
  viewer: InstanceType<typeof PdfJsViewer>
  eventBus: InstanceType<typeof EventBus>
  findController: InstanceType<typeof PDFFindController>
  dispose: () => void
} {
  let cancelled = false
  const eventBus = new EventBus()
  const linkService = new PDFLinkService({ eventBus })
  const findController = new PDFFindController({ linkService, eventBus })
  const abortController = new AbortController()
  const viewer = new PdfJsViewer({
    container,
    viewer: viewerDiv,
    eventBus,
    linkService,
    findController,
    textLayerMode: 1,
    removePageBorders: true,
    abortSignal: abortController.signal
  })
  linkService.setViewer(viewer)

  const handleScaleChanging = (evt: { scale: number }): void => {
    if (!cancelled) {
      onScaleChanging(evt.scale)
    }
  }
  eventBus.on('scalechanging', handleScaleChanging)

  // Why: Chromium reports trackpad pinch as ctrl-wheel; unclaimed, it only scrolls the PDF.
  container.addEventListener(
    'wheel',
    (event) => {
      const preference = zoomPdfViewerWithWheel(viewer, event, scaleBounds, () => {
        const page = viewer.getPageView(viewer.currentPageNumber - 1)
        // Why: pdf.js's 'page-width' scale, given removePageBorders (no padding) and no spreads.
        return page ? (container.clientWidth / page.width) * page.scale : null
      })
      if (preference !== null) {
        onWheelZoom(preference)
      }
    },
    { passive: false, signal: abortController.signal }
  )

  const handlePagesInit = (): void => {
    // Why: pdf.js drops a preset scale set before its page views exist, leaving the PDF at 100%.
    applyPdfScalePreference(viewer, getScalePreference(), scaleBounds)
  }

  // Why: pdf.js computes 'page-width' once; split resizes and maximize must refit it.
  let refitTimer: ReturnType<typeof setTimeout> | null = null
  const refitPageWidth = (): void => {
    refitTimer = null
    // Why: a hidden pane measures zero wide and would fit the pages to nothing.
    if (container.clientWidth > 0 && viewer.pagesCount > 0 && viewer.currentScaleValue === 'page-width') {
      viewer.currentScaleValue = 'page-width'
    }
  }
  const fitWidthObserver = new ResizeObserver(() => {
    // Why: each refit re-renders the visible pages, so wait for a split drag to settle.
    if (refitTimer !== null) {
      clearTimeout(refitTimer)
    }
    refitTimer = setTimeout(refitPageWidth, PAGE_WIDTH_REFIT_SETTLE_MS)
  })
  // Why: border-box ignores the scrollbar a refit can toggle, which would refit again in a loop.
  fitWidthObserver.observe(container, { box: 'border-box' })
  eventBus.on('pagesinit', handlePagesInit)

  const dispose = (): void => {
    if (cancelled) {
      return
    }
    cancelled = true
    fitWidthObserver.disconnect()
    if (refitTimer !== null) {
      clearTimeout(refitTimer)
    }
    eventBus.off('pagesinit', handlePagesInit)
    eventBus.off('scalechanging', handleScaleChanging)
    // Why: detach cancels renders and clears the find controller before worker destruction.
    try {
      viewer.setDocument(null as unknown as pdfjsLib.PDFDocumentProxy)
    } finally {
      // Why: setDocument(null) does not release pdf.js's scroll listener and ResizeObserver.
      abortController.abort()
      // Why: the default localization service owns a separate MutationObserver.
      void viewer.l10n?.destroy?.().catch(() => {})
    }
  }
  try {
    viewer.setDocument(doc)
    linkService.setDocument(doc)
    findController.setDocument(doc)
    applyPdfScalePreference(viewer, getScalePreference(), scaleBounds)
  } catch (error) {
    dispose()
    throw error
  }
  return { viewer, eventBus, findController, dispose }
}
