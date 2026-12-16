// Ported from stablyai/orca @ ccd4592:
//   src/renderer/src/components/native-chat/attachments/intake/native-chat-pane-file-drop.ts
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes:
//   1. OS files only: Orca's workspace-file drags (its file tree's in-app drags, handed to the composer) and their
//      nested sinks are not ported; Fire has no file tree yet. The nested-owner rule stays: over another drop
//      owner inside the pane, the pane shows no overlay.
//   2. The handlers are plain DOM listeners (the host adds them, capture phase, to the pane body it already has)
//      instead of React's capture props on Orca's wrapper.
//   3. A claim's captured drop takes the page's Files (Orca's web build holds them behind path tokens).
import { hasNativeFileDragTypes } from '../../../../lib/os-file-drop-cancellation-guard';
import { OS_FILE_DROP_OWNER_ATTRIBUTE } from '../../../../hooks/use-os-file-drop-owner';

/** Workspace files use composer handlers in Orca; here only OS files exist. */
export type NativeChatPaneDragKind = 'os';

export type NativeChatPaneDragEvent = {
  currentTarget: EventTarget | null;
  target?: EventTarget | null;
  dataTransfer: Pick<DataTransfer, 'types'> | null;
  relatedTarget: EventTarget | null;
};

export type CapturedNativeChatDrop = (files: File[]) => Promise<void>;

export type NativeChatPaneDropClaim = {
  destinationKey: string;
  captureExternalDrop: () => CapturedNativeChatDrop;
  /** A guarded composer refuses the drop, so the pane must not invite one. */
  disabled: boolean;
};

type ContainsNodes = { contains: (node: Node | null) => boolean };

function isNode(value: unknown): value is Node {
  return typeof value === 'object' && value !== null && typeof (value as Node).nodeType === 'number';
}

export function nativeChatPaneDragKind(dataTransfer: Pick<DataTransfer, 'types'> | null): NativeChatPaneDragKind | null {
  if (!dataTransfer) {
    return null;
  }
  return hasNativeFileDragTypes(dataTransfer.types) ? 'os' : null;
}

/** Crossing child boundaries must not end pane hover state. */
export function movedWithinDropSurface(event: NativeChatPaneDragEvent): boolean {
  const enteredNode = event.relatedTarget;
  const surface = event.currentTarget as unknown as ContainsNodes | null;
  return isNode(enteredNode) && Boolean(surface?.contains(enteredNode));
}

function nestedOwner(event: NativeChatPaneDragEvent): Element | null {
  const target = event.target as Element | null | undefined;
  const owner = target && typeof target.closest === 'function' ? target.closest(`[${OS_FILE_DROP_OWNER_ATTRIBUTE}]`) : null;
  return owner !== event.currentTarget ? owner : null;
}

function overNestedOwner(event: NativeChatPaneDragEvent): boolean {
  return nestedOwner(event) !== null;
}

/** OS drops use the nearest native owner; the pane shows its overlay while one of them is over it. */
export function makeNativeChatPaneFileDropHandlers(host: {
  getClaim: (event: NativeChatPaneDragEvent) => NativeChatPaneDropClaim | null;
  setDragActive: (active: boolean) => void;
}): {
  onDragEnterCapture: (event: NativeChatPaneDragEvent) => void;
  onDragLeaveCapture: (event: NativeChatPaneDragEvent) => void;
  onDragOverCapture: (event: NativeChatPaneDragEvent) => void;
  onDropCapture: (event: NativeChatPaneDragEvent) => void;
} {
  const showsDropTarget = (event: NativeChatPaneDragEvent): boolean => {
    const kind = nativeChatPaneDragKind(event.dataTransfer);
    if (kind === null || overNestedOwner(event)) {
      return false;
    }
    const claim = host.getClaim(event);
    return claim !== null && !claim.disabled;
  };

  return {
    onDragEnterCapture(event) {
      if (showsDropTarget(event)) {
        host.setDragActive(true);
      }
    },
    onDragOverCapture(event) {
      if (showsDropTarget(event)) {
        host.setDragActive(true);
      } else if (overNestedOwner(event)) {
        host.setDragActive(false);
      }
    },
    onDragLeaveCapture(event) {
      if (nativeChatPaneDragKind(event.dataTransfer) === null || movedWithinDropSurface(event)) {
        return;
      }
      host.setDragActive(false);
    },
    onDropCapture() {
      host.setDragActive(false);
    },
  };
}
