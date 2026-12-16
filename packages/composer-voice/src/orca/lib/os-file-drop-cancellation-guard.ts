// Ported from stablyai/orca @ ccd4592:
//   src/renderer/src/lib/os-file-drop-cancellation-guard.ts
//   src/shared/file-import/native-file-drop.ts (ORCA_INTERNAL_FILE_DRAG_TYPE, hasNativeFileDragTypes)
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes:
//   1. The guard is Orca's: a file dragged over any part of the page that no owner takes (the side panel, a tab strip,
//      the rail) shows "no drop" and is never opened by the browser in place of the page. Orca's web build installs it
//      once in its main.tsx; Fire installs it from the pane drop surface (idempotent), so both doors get it and
//      neither main.tsx changes.
//   2. Orca's workspace-file drag types (its file tree's in-app drags) are kept in the check as the strings they are;
//      Fire has no file tree yet, so no drag carries them.

export const ORCA_INTERNAL_FILE_DRAG_TYPE = 'text/x-orca-file-path';
/** Orca: lib/workspace-file-drag.ts (WORKSPACE_FILE_PATHS_MIME, WORKSPACE_FILE_DRAG_SOURCE_MIME). */
const WORKSPACE_FILE_PATHS_MIME = 'text/x-orca-file-paths';
const WORKSPACE_FILE_DRAG_SOURCE_MIME = 'application/x-orca-workspace-file-source';

function getDataTransferTypes(types: Iterable<string> | ArrayLike<string> | null | undefined): string[] {
  return types ? Array.from(types) : [];
}

export function hasNativeFileDragTypes(types: Iterable<string> | ArrayLike<string> | null | undefined): boolean {
  const values = getDataTransferTypes(types);
  return values.includes('Files') && !values.includes(ORCA_INTERNAL_FILE_DRAG_TYPE);
}

export function hasOsFileDragTypes(types: Iterable<string> | ArrayLike<string> | null | undefined): boolean {
  if (!hasNativeFileDragTypes(types)) {
    return false;
  }
  const values = Array.from(types ?? []);
  return !values.includes(WORKSPACE_FILE_PATHS_MIME) && !values.includes(WORKSPACE_FILE_DRAG_SOURCE_MIME);
}

let disposeInstalledGuard: (() => void) | null = null;

export function installOsFileDropCancellationGuard(target: Pick<Document, 'addEventListener' | 'removeEventListener'> = document): () => void {
  if (disposeInstalledGuard) {
    return disposeInstalledGuard;
  }

  const claimedBeforeGuard = new WeakSet<DragEvent>();
  const onCapture = (event: DragEvent): void => {
    if (!hasOsFileDragTypes(event.dataTransfer?.types)) {
      return;
    }
    if (event.defaultPrevented) {
      claimedBeforeGuard.add(event);
    }
    event.preventDefault();
  };
  const onUnclaimed = (event: DragEvent): void => {
    if (!hasOsFileDragTypes(event.dataTransfer?.types) || claimedBeforeGuard.has(event)) {
      return;
    }
    event.preventDefault();
    if (event.dataTransfer) {
      event.dataTransfer.dropEffect = 'none';
    }
  };

  target.addEventListener('dragover', onCapture as EventListener, true);
  target.addEventListener('drop', onCapture as EventListener, true);
  target.addEventListener('dragover', onUnclaimed as EventListener);
  target.addEventListener('drop', onUnclaimed as EventListener);

  const dispose = (): void => {
    target.removeEventListener('dragover', onCapture as EventListener, true);
    target.removeEventListener('drop', onCapture as EventListener, true);
    target.removeEventListener('dragover', onUnclaimed as EventListener);
    target.removeEventListener('drop', onUnclaimed as EventListener);
    if (disposeInstalledGuard === dispose) {
      disposeInstalledGuard = null;
    }
  };
  disposeInstalledGuard = dispose;
  return dispose;
}
