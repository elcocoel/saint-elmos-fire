// Orca's image viewer geometry, its zoom keys and its PNG layout, as ported.
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  getFittedPanZoomView,
  getPanZoomFitScale,
  getPanZoomViewOffset,
  panView,
  zoomViewAt,
} from '../src/orca/shared/pan-zoom-view.ts';
import { IMAGE_VIEWER_ZOOM_STEP, getPinchZoomFactor, getWheelDeltaPixels } from '../src/orca/components/editor/image-viewer-zoom.ts';
import { imagePngLayout } from '../src/orca/components/editor/image-png-export.ts';
import { clipboardImageCopyErrorDescription } from '../src/orca/lib/clipboard-image-copy.ts';
import { CLIPBOARD_IMAGE_TOO_LARGE_ERROR } from '../src/orca/shared/clipboard-image.ts';

test('fit never enlarges a raster and leaves 16 px of padding', () => {
  assert.equal(getPanZoomFitScale({ width: 100, height: 100 }, { width: 1000, height: 800 }), 1);
  assert.equal(getPanZoomFitScale({ width: 2000, height: 1000 }, { width: 1032, height: 800 }), 0.5);
});

test('zooming at a point keeps that point under the cursor', () => {
  const content = { width: 2000, height: 1000 };
  const viewport = { width: 1032, height: 800 };
  const fitScale = getPanZoomFitScale(content, viewport);
  const view = getFittedPanZoomView(content);
  const anchor = { x: 300, y: 200 };
  const before = getPanZoomViewOffset(view, viewport, fitScale * view.zoom);
  const point = { x: (anchor.x - before.x) / (fitScale * view.zoom), y: (anchor.y - before.y) / (fitScale * view.zoom) };
  const next = zoomViewAt({ view, nextZoom: 2, anchor, viewport, fitScale, content });
  const after = getPanZoomViewOffset(next, viewport, fitScale * next.zoom);
  assert.ok(Math.abs(after.x + point.x * fitScale * next.zoom - anchor.x) < 1e-6);
  assert.ok(Math.abs(after.y + point.y * fitScale * next.zoom - anchor.y) < 1e-6);
});

test('a pan never takes the content out of reach', () => {
  const content = { width: 100, height: 100 };
  const moved = panView(getFittedPanZoomView(content), { x: 10_000, y: -10_000 }, 1, content);
  assert.deepEqual(moved.center, { x: 0, y: 100 });
});

test('Orca’s zoom step, wheel lines and pinch', () => {
  assert.equal(IMAGE_VIEWER_ZOOM_STEP, 1.25);
  assert.equal(getWheelDeltaPixels(3, 1), 48);
  assert.ok(getPinchZoomFactor(-10, 0) > 1 && getPinchZoomFactor(10, 0) < 1);
  assert.equal(getPinchZoomFactor(0, 0), 1);
});

test('a vector renders at 2x within the clipboard budget; too large says so', () => {
  assert.deepEqual(imagePngLayout({ width: 100, height: 50 }), { width: 200, height: 100, pixelRatio: 2 });
  assert.equal(imagePngLayout({ width: 0, height: 10 }), null);
  assert.equal(clipboardImageCopyErrorDescription(new Error(CLIPBOARD_IMAGE_TOO_LARGE_ERROR)), 'The image is too large to copy.');
  assert.equal(clipboardImageCopyErrorDescription(new Error('other')), undefined);
});
