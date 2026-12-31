// Ported from stablyai/orca @ ccd4592:
//   src/shared/native-chat/tools/native-chat-tool-viewed-images.ts (nativeChatToolRunViewedImages)
//   src/shared/file-preview/file-preview-kind.ts, image-mime-types.ts and raster-image-preview-limits.ts
//     (isRasterImagePath: the image extensions whose type is a raster one)
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes: a run's calls are OrcaToolCalls (one ItemView each, its result folded
// into its state), so Orca's call/result pairing is the call itself; Orca's toolFilePath is createToolInputDisplay's
// file path (the same normalisation); "absolute" is a leading slash or a Windows drive;
// another app's call can carry its pictures itself (`images`).
import type { NativeChatImageRefBlock } from '../components/native-chat/media/images/native-chat-image-label';
import { isWindowsDrivePath } from './native-chat-href-routing';
import {
  createToolInputDisplay,
  isNativeChatAskCall,
  nativeChatFullCommand,
  nativeChatToolCategory,
  nativeChatToolLineLabel,
  type OrcaToolCall,
} from './native-chat-tool-run';

/** The image extensions Orca's previews know whose type an image element draws without an SVG engine. */
const RASTER_IMAGE_EXTENSIONS: ReadonlySet<string> = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.ico']);

const NO_IMAGES: NativeChatImageRefBlock[] = [];

/** The extension as `.ext`, lower-cased; a bare dotfile has none (Orca's filePreviewExtension). */
function filePreviewExtension(filePath: string): string {
  const name = filePath.slice(Math.max(filePath.lastIndexOf('/'), filePath.lastIndexOf('\\')) + 1);
  const dot = name.lastIndexOf('.');
  return dot <= 0 ? '' : name.slice(dot).toLowerCase();
}

export function isRasterImagePath(filePath: string): boolean {
  return RASTER_IMAGE_EXTENSIONS.has(filePreviewExtension(filePath));
}

/** The raster image a file-read tool names. A shell read (Codex's `cat x.png`) and an SVG read hand
 *  the agent text, not a picture; hosts read only absolute paths. */
function imageReadPath(call: OrcaToolCall): string | null {
  if (nativeChatToolCategory(call.name, call.mcpIdentity) !== 'read' || nativeChatFullCommand(call.input) !== null) {
    return null;
  }
  const path = createToolInputDisplay(call.input).filePath;
  return path !== null && (path.startsWith('/') || isWindowsDrivePath(path)) && isRasterImagePath(path) ? path : null;
}

/** Image files a run's tools read (Orca's results hold only the bytes, so each call's path names its image), and the
 *  pictures another app's calls gave back, which stand for the path when a call has both. */
export function nativeChatToolRunViewedImages(calls: readonly OrcaToolCall[]): NativeChatImageRefBlock[] {
  // Most runs read no images, so they skip the rest.
  if (!calls.some((call) => call.images || imageReadPath(call) !== null)) {
    return NO_IMAGES;
  }
  const paths = new Set<string>();
  for (const call of calls) {
    if (isNativeChatAskCall(call)) continue; // Orca reads the run's work, not its asks
    if (call.images) {
      for (const image of call.images) if (image.path) paths.add(image.path);
      continue;
    }
    const path = imageReadPath(call);
    // Only a read that finished without error showed the agent its image.
    if (path !== null && nativeChatToolLineLabel(call).verb === 'read') {
      paths.add(path);
    }
  }
  return Array.from(paths, (path) => ({ type: 'image-ref', path }));
}
