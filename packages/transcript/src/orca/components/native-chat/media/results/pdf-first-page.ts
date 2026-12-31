// Fire's own: a PDF's first page as a picture, with the viewer's pdf.js set as the viewer sets it (PdfViewer.tsx).
import * as pdfjsLib from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { buildPdfJsDocumentOptions } from '@elmo/files/orca/components/editor/pdf-document-loader';

pdfjsLib.GlobalWorkerOptions.workerSrc = workerUrl;

/** The page's width in the canvas's own pixels; the card scales it. */
const PAGE_PIXELS = 960;

export async function drawPdfFirstPage(url: string, canvas: HTMLCanvasElement, signal: AbortSignal): Promise<void> {
  const task = pdfjsLib.getDocument(buildPdfJsDocumentOptions({ url }, document.baseURI));
  try {
    const page = await (await task.promise).getPage(1);
    if (signal.aborted) return;
    const viewport = page.getViewport({ scale: PAGE_PIXELS / page.getViewport({ scale: 1 }).width });
    canvas.width = Math.round(viewport.width);
    canvas.height = Math.round(viewport.height);
    await page.render({ canvas, viewport }).promise;
  } finally {
    void task.destroy().catch(() => {});
  }
}
