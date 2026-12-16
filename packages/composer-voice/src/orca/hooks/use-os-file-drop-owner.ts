// Ported from stablyai/orca @ ccd4592:
//   src/renderer/src/hooks/use-os-file-drop-owner.ts
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes:
//   1. The body of Orca's callback ref as a plain attach/detach (`attachOsFileDropOwner(root, options)`), for a root
//      the host already has (Fire's pane body) instead of one it renders.
//   2. Only Orca's web path: a page has no `getPathForFile`, so a drop delivers the browser Files themselves (Orca's
//      `acceptsBrowserFiles`, which holds them behind tokens for its path-based composer; Fire's intake takes
//      Files). Orca's desktop path preparation (prepareOsFileDropPaths, consumers) is not ported.
//   3. Kept as Orca has them: the nearest owner takes the drop, dragover says copy or none, an untrusted (scripted)
//      drop is swallowed and ignored, more than 256 files is refused whole, and deliveries run in order per sequence.
import { NATIVE_FILE_DROP_MAX_PATHS } from '../components/native-chat/attachments/intake/native-chat-attachment-notices';
import type { NativeFileDropRejectedPayload } from '../lib/native-file-drop-rejection-message';
import { hasOsFileDragTypes } from '../lib/os-file-drop-cancellation-guard';

/** Orca: shared/file-import/native-file-drop-preparation.ts. */
export const OS_FILE_DROP_OWNER_ATTRIBUTE = 'data-os-file-drop-owner';

export type OsFileDropSequence = { deliveryTail: Promise<void> };

/** Create once per destination and share across its sibling roots. */
export function createOsFileDropSequence(): OsFileDropSequence {
  return { deliveryTail: Promise.resolve() };
}

/** Orca's PreparedDroppedPaths, with the page's Files in place of paths. */
export type PreparedDroppedFiles = { files: File[]; failures: NativeFileDropRejectedPayload[] };

type OsFileDropContext<Destination> = {
  target: EventTarget | null;
  destination?: Destination;
};

export type OsFileDropOwnerOptions<Destination> = {
  canAccept?: boolean | ((event: DragEvent) => boolean);
  captureDestination?: (event: DragEvent) => Destination;
  sequence: OsFileDropSequence;
  onDrop: (prepared: PreparedDroppedFiles, context: OsFileDropContext<Destination>) => void | Promise<void>;
};

/** The element an owner listens on (an HTMLElement on the page). */
export type OsFileDropRoot = Pick<HTMLElement, 'addEventListener' | 'removeEventListener' | 'setAttribute' | 'removeAttribute'>;

const registeredRoots = new WeakMap<object, true>();

function isNearestOwner(root: OsFileDropRoot, event: DragEvent): boolean {
  for (const entry of event.composedPath()) {
    if (registeredRoots.has(entry)) {
      return entry === root;
    }
  }
  return false;
}

/** Make `root` the owner of OS file drops inside it (nearest owner wins); returns its detach. */
export function attachOsFileDropOwner<Destination = undefined>(
  root: OsFileDropRoot,
  options: OsFileDropOwnerOptions<Destination> | (() => OsFileDropOwnerOptions<Destination>),
): () => void {
  const current = (): OsFileDropOwnerOptions<Destination> => (typeof options === 'function' ? options() : options);
  let attached = true;
  const canAccept = (event: DragEvent): boolean => {
    const availability = current().canAccept;
    return typeof availability === 'function' ? availability(event) : availability !== false;
  };

  const onDragOver = (event: DragEvent): void => {
    if (!hasOsFileDragTypes(event.dataTransfer?.types) || !isNearestOwner(root, event)) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    if (event.dataTransfer) {
      event.dataTransfer.dropEffect = canAccept(event) ? 'copy' : 'none';
    }
  };

  const onDrop = (event: DragEvent): void => {
    if (!hasOsFileDragTypes(event.dataTransfer?.types) || !isNearestOwner(root, event)) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    if (!event.isTrusted) {
      return;
    }
    if (!canAccept(event)) {
      return;
    }

    const currentOptions = current();
    const context: OsFileDropContext<Destination> = { target: event.target };
    if (currentOptions.captureDestination) {
      context.destination = currentOptions.captureDestination(event);
    }
    const files = Array.from(event.dataTransfer?.files ?? []);
    const { sequence, onDrop: deliver } = currentOptions;
    const queueDelivery = (prepared: PreparedDroppedFiles): void => {
      sequence.deliveryTail = sequence.deliveryTail
        .then(async () => {
          // An owner detached meanwhile delivers nothing.
          if (attached) {
            await deliver(prepared, context);
          }
        })
        .catch((error: unknown) => console.error('OS file drop owner callback failed', error));
    };
    if (files.length > NATIVE_FILE_DROP_MAX_PATHS) {
      queueDelivery({
        files: [],
        failures: [{ target: 'rejected', reason: 'too-many-paths', pathCount: files.length, byteLength: 0 }],
      });
      return;
    }
    queueDelivery({ files, failures: [] });
  };

  root.setAttribute(OS_FILE_DROP_OWNER_ATTRIBUTE, '');
  registeredRoots.set(root, true);
  root.addEventListener('dragover', onDragOver as EventListener, true);
  root.addEventListener('drop', onDrop as EventListener, true);
  return () => {
    attached = false;
    root.removeEventListener('dragover', onDragOver as EventListener, true);
    root.removeEventListener('drop', onDrop as EventListener, true);
    registeredRoots.delete(root);
    root.removeAttribute(OS_FILE_DROP_OWNER_ATTRIBUTE);
  };
}
