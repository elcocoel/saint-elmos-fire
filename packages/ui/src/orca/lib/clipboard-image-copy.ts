// Ported from stablyai/orca @ ccd4592: src/renderer/src/lib/clipboard-image-copy.ts
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes: Orca's desktop writes the PNG through its IPC (window.api.ui.writeClipboardImage), and its web build
// turns Copy as PNG off because its preload can't write images. A page on 127.0.0.1 is a secure context, so here
// the PNG goes through the browser's own clipboard: a ClipboardItem holding the PNG as a promise, so the click's
// activation still covers the write while the PNG is made. The words are Orca's English.
import { CLIPBOARD_IMAGE_TOO_LARGE_ERROR } from '../shared/clipboard-image';

/** Writes a PNG (made by `png`, a data URL) to the system clipboard. */
export async function writeClipboardPng(png: Promise<string>): Promise<void> {
  if (typeof ClipboardItem === 'undefined' || !navigator.clipboard?.write) {
    throw new Error('This browser cannot copy images');
  }
  const blob = png.then(async (dataUrl) => (await fetch(dataUrl)).blob());
  await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
}

export function imageCopiedMessage(): string {
  return 'Copied as PNG';
}

export function imageCopyFailedMessage(): string {
  return 'Could not copy image';
}

/** Explains a refused image copy. */
export function clipboardImageCopyErrorDescription(error: unknown): string | undefined {
  return error instanceof Error && error.message.includes(CLIPBOARD_IMAGE_TOO_LARGE_ERROR)
    ? 'The image is too large to copy.'
    : undefined;
}
