// Ported from stablyai/orca @ ccd4592: src/renderer/src/components/editor/pdf-document-loader.ts and
//   pdf-js-document-options.ts
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes:
//   1. The source is the engine's URL for the file (GET …/files/raw, which answers Range): pdf.js reads it by range in
//      Orca's readChunk-sized pieces, in place of Orca's orca-media range transport and its base64 form.
//   2. pdf.js's character maps, standard fonts and wasm decoders are served from the door's own build (apps/fire's
//      Vite config copies them to pdfjs/), as Orca serves them from its renderer.
//   3. English words (no i18n). Otherwise Orca's loader as it is: one document shown at a time, a replaced or disposed
//      load destroyed, a password-protected PDF said as such.
import * as pdfjsLib from 'pdfjs-dist'

type PdfLoadingTask = ReturnType<typeof pdfjsLib.getDocument>

/** Orca's MAX_FILE_RANGE_READ_BYTES: one engine read per range request instead of pdf.js's 64 KiB default. */
const RANGE_CHUNK_BYTES = 512 * 1024

export type PdfDocumentSource = { url: string }

export type PdfDocumentLoader = {
  load: (source: PdfDocumentSource) => void
  dispose: () => void
}

export function buildPdfJsDocumentOptions(source: PdfDocumentSource, baseUrl: string) {
  return {
    url: new URL(source.url, baseUrl).href,
    rangeChunkSize: RANGE_CHUNK_BYTES,
    cMapUrl: new URL('pdfjs/cmaps/', baseUrl).href,
    cMapPacked: true,
    standardFontDataUrl: new URL('pdfjs/standard_fonts/', baseUrl).href,
    wasmUrl: new URL('pdfjs/wasm/', baseUrl).href
  }
}

export function createPdfDocumentLoader({
  display,
  onError
}: {
  display: (doc: pdfjsLib.PDFDocumentProxy) => () => void
  onError: (message: string | null) => void
}): PdfDocumentLoader {
  const tasks = new Set<PdfLoadingTask>()
  let pending: PdfLoadingTask | null = null
  let displayed: { task: PdfLoadingTask; detach: () => void } | null = null
  let disposed = false

  const destroy = (task: PdfLoadingTask): void => {
    if (tasks.delete(task)) {
      void task.destroy().catch(() => {})
    }
  }
  const fail = (error: unknown): void => {
    onError(error instanceof Error && error.name === 'PasswordException' ? 'This PDF is password-protected' : 'Failed to load PDF preview')
  }

  return {
    load: (source) => {
      if (disposed) {
        return
      }
      if (pending) {
        destroy(pending)
        pending = null
      }
      const previous = displayed
      displayed = null
      try {
        // Why: flush the reader's position before the replacement restores it.
        previous?.detach()
      } finally {
        if (previous) {
          destroy(previous.task)
        }
      }
      onError(null)
      let task: PdfLoadingTask
      try {
        task = pdfjsLib.getDocument(buildPdfJsDocumentOptions(source, document.baseURI))
      } catch (error) {
        fail(error)
        return
      }
      tasks.add(task)
      pending = task
      void task.promise.then(
        (doc) => {
          if (disposed || pending !== task) {
            return
          }
          pending = null
          try {
            displayed = { task, detach: display(doc) }
            onError(null)
          } catch (error) {
            destroy(task)
            fail(error)
          }
        },
        (error: unknown) => {
          if (disposed || pending !== task) {
            return
          }
          pending = null
          destroy(task)
          fail(error)
        }
      )
    },
    dispose: () => {
      if (disposed) {
        return
      }
      disposed = true
      pending = null
      try {
        displayed?.detach()
      } finally {
        displayed = null
        for (const task of tasks) {
          destroy(task)
        }
      }
    }
  }
}
