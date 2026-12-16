// Ported from stablyai/orca @ ccd4592:
//   src/renderer/src/components/native-chat/paste/native-chat-clipboard-payload.ts (copied files attach as files)
//   src/renderer/src/web/preload-api/web-clipboard-api.ts:205-225 (readClipboardImagePngBase64: the clipboard image,
//     as PNG, shrunk to fit Orca's clipboard limits)
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes (attachments A4): read from the paste event's DataTransfer (Orca's web build reads navigator.clipboard,
// which asks for a permission a paste already carries); the PNG comes as a Blob for the uploader, not base64.
import { convertImageBlobToPng } from '@elmo/ui/orca/lib/image-blob-png';
import { assertClipboardImageByteLengthWithinLimit } from '@elmo/ui/orca/shared/clipboard-image';

export type ClipboardAttachmentPayload =
  | Readonly<{ kind: 'image'; image: Blob }>
  | Readonly<{ kind: 'files'; files: readonly File[] }>
  | null;

/** What a paste carries for the attachment intake: copied files, else an image, else nothing (text passes on). */
export function clipboardAttachmentPayload(data: DataTransfer | null): ClipboardAttachmentPayload {
  if (!data) return null;
  const files = [...(data.files ?? [])];
  // A screenshot pasted from the system arrives as one image file with a generic name ("image.png"); a copied
  // Finder file keeps its own name. Several files, or one that isn't an image, are files.
  if (files.length > 1 || (files.length === 1 && !files[0]!.type.startsWith('image/'))) return { kind: 'files', files };
  const image = files[0] ?? [...(data.items ?? [])].find((item) => item.kind === 'file' && item.type.startsWith('image/'))?.getAsFile();
  if (image) {
    const copiedFile = files.length === 1 && !/^image\.(png|jpe?g|gif|webp|tiff?)$/i.test(image.name) && image.name !== '';
    return copiedFile ? { kind: 'files', files: [image] } : { kind: 'image', image };
  }
  return null;
}

/** Orca's paste: the image as PNG, shrunk to fit 32 MP and the 18 MiB save limit. */
export async function clipboardImageAsPng(image: Blob): Promise<Blob> {
  assertClipboardImageByteLengthWithinLimit(image.size);
  return convertImageBlobToPng(image, { downscaleToFit: true });
}
