// Ported from stablyai/orca @ ccd4592: src/renderer/src/components/editor/use-viewer-zoom-commands.ts and
// viewer-zoom-request.ts (the 'popup' path).
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes: Orca's Cmd/Ctrl + / - / 0 arrive from its app menu as a viewer-zoom request sent into the front
// dialog. A page has no app menu, so here the open viewer reads those keys itself (Cmd on a Mac, Ctrl
// elsewhere; `=` and `+` both zoom in), and takes them from the browser's page zoom while it is open.
import { useEffect } from 'react';
import { registerScoped } from '@elmo/surface/keys';
import { fail, ok } from '@elmo/surface/command-kit';
import { IMAGE_VIEWER_ZOOM_STEP } from './image-viewer-zoom';
import type { PanZoomViewport } from './use-pan-zoom-viewport';

export type ViewerZoomDirection = 'in' | 'out' | 'reset';

/** Cmd/Ctrl +, -, 0 zoom this viewer while it is open (Orca's popup priority: the front viewer only). Its keys run
 *  viewer.zoom from the page's keys (the window as data): every open viewer answers it, and only the one
 *  in the front dialog takes it. */
export function useViewerZoomCommands(panZoom: PanZoomViewport, _priority: 'popup' = 'popup'): void {
  const { canvas, zoomBy, fit } = panZoom;
  useEffect(() => {
    if (!canvas) return;
    return registerScoped('viewer.zoom', { where: 'image viewer', description: 'Zoom the image viewer in front: in, out, or reset (fit) (Zoom In on Image, Zoom Out of Image, Fit Image).',
      properties: { direction: { type: 'string', enum: ['in', 'out', 'reset'], description: 'in, out or reset.' } }, required: ['direction'] }, {
      root: () => canvas, anywhere: true,
      run: (args) => {
        // A request belongs only to the viewer in the front dialog (the last one opened).
        const front = [...document.querySelectorAll('[role="dialog"][aria-modal="true"]')].at(-1);
        if (!front || !front.contains(canvas)) return fail('unavailable', 'No image viewer is in front.');
        const direction = args.direction as ViewerZoomDirection;
        if (direction === 'reset') fit();
        else zoomBy(direction === 'in' ? IMAGE_VIEWER_ZOOM_STEP : 1 / IMAGE_VIEWER_ZOOM_STEP);
        return ok({ said: direction === 'reset' ? 'The image fits.' : `The image is zoomed ${direction}.` });
      },
    });
  }, [canvas, fit, zoomBy]);
}
