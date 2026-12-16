// Ported from stablyai/orca @ ccd4592:
//   src/renderer/src/components/native-chat/attachments/intake/NativeChatPaneFileDropSurface.tsx
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes:
//   1. The whole chat pane takes the drop, as in Orca, but the surface is the pane body Fire already has
//      (`[data-tab-group-body-id]`, where Orca's chat view sits in its tab group) instead of a new wrapper around the
//      chat: a hidden anchor finds it, the drop owner and the hover listeners go on it, and the overlay is portalled
//      into it only while files are dragged over it. With nothing dragged the pane's markup is as it was (plus the
//      owner's data attribute).
//   2. The claim comes from the host as a prop (Orca: the composer publishes it through a context and the focused
//      scope picks one; a Fire pane has one chat). No queued-message destination ("Drop to attach to this
//      message"): Fire has no queued-message editor.
//   3. A drop's failures go to the floor's lifecycle toast as one line (Orca: sonner's title and description).
//   4. Orca's page guard (a stray file drop never opens in place of the page) is installed from here, once.
//   5. lucide's Paperclip is Phosphor's; Tailwind is fm-drop-* (native-chat-pane-file-drop.css, Fire's
//      tokens); i18n is English.
'use client';

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Paperclip } from '@phosphor-icons/react';
import { attachOsFileDropOwner, createOsFileDropSequence } from '../../../../hooks/use-os-file-drop-owner';
import { installOsFileDropCancellationGuard } from '../../../../lib/os-file-drop-cancellation-guard';
import { nativeFileDropRejectionNotice } from '../../../../lib/native-file-drop-rejection-message';
import {
  makeNativeChatPaneFileDropHandlers,
  type CapturedNativeChatDrop,
  type NativeChatPaneDropClaim,
  type NativeChatPaneDragEvent,
} from './native-chat-pane-file-drop';
import './native-chat-pane-file-drop.css';

/** The pane body the anchor sits in (Fire's floor and a single chat's frame both draw one), else its parent. */
function paneBodyOf(anchor: HTMLElement | null): HTMLElement | null {
  return (anchor?.closest('[data-tab-group-body-id]') as HTMLElement | null) ?? anchor?.parentElement ?? null;
}

export function NativeChatPaneFileDropSurface({
  claim,
  onNotice,
}: {
  /** This pane's destination; null takes no drop (an empty pane). */
  claim: NativeChatPaneDropClaim | null;
  onNotice: (text: string) => void;
}): React.JSX.Element {
  const anchor = useRef<HTMLSpanElement>(null);
  const [surface, setSurface] = useState<HTMLElement | null>(null);
  const [isDragActive, setIsDragActive] = useState(false);
  // Read the claim at event time so guard changes apply to the current drag.
  const claimRef = useRef(claim);
  const noticeRef = useRef(onNotice);
  useLayoutEffect(() => {
    claimRef.current = claim;
    noticeRef.current = onNotice;
  });
  const disabled = !claim || claim.disabled;
  // A guard transition ends the current hover before the next paint.
  useLayoutEffect(() => {
    if (disabled) setIsDragActive(false);
  }, [disabled]);
  useLayoutEffect(() => {
    setSurface(paneBodyOf(anchor.current));
  }, []);
  useEffect(() => {
    installOsFileDropCancellationGuard();
  }, []);

  useLayoutEffect(() => {
    if (!surface) return;
    const getClaim = (): NativeChatPaneDropClaim | null => claimRef.current;
    const handlers = makeNativeChatPaneFileDropHandlers({ getClaim, setDragActive: setIsDragActive });
    const listeners: [string, (event: DragEvent) => void][] = [
      ['dragenter', (event) => handlers.onDragEnterCapture(event as unknown as NativeChatPaneDragEvent)],
      ['dragover', (event) => handlers.onDragOverCapture(event as unknown as NativeChatPaneDragEvent)],
      ['dragleave', (event) => handlers.onDragLeaveCapture(event as unknown as NativeChatPaneDragEvent)],
      ['drop', (event) => handlers.onDropCapture(event as unknown as NativeChatPaneDragEvent)],
    ];
    // The hover listeners first, then the owner (Orca: React's capture props run before the owner's native ones).
    for (const [type, listener] of listeners) surface.addEventListener(type, listener as EventListener, true);
    const detachOwner = attachOsFileDropOwner<CapturedNativeChatDrop | undefined>(surface, {
      sequence: createOsFileDropSequence(),
      canAccept: () => {
        const current = getClaim();
        return Boolean(current && !current.disabled);
      },
      captureDestination: () => getClaim()?.captureExternalDrop(),
      onDrop: async (prepared, { destination }) => {
        setIsDragActive(false);
        for (const failure of prepared.failures) noticeRef.current(nativeFileDropRejectionNotice(failure));
        if (prepared.files.length > 0) await destination?.(prepared.files);
      },
    });
    // End hover even when the gesture finishes outside this pane.
    const clear = (): void => setIsDragActive(false);
    document.addEventListener('drop', clear, true);
    document.addEventListener('dragend', clear, true);
    return () => {
      for (const [type, listener] of listeners) surface.removeEventListener(type, listener as EventListener, true);
      detachOwner();
      document.removeEventListener('drop', clear, true);
      document.removeEventListener('dragend', clear, true);
      setIsDragActive(false);
    };
  }, [surface]);

  return (
    <>
      <span ref={anchor} hidden className="fm-drop-anchor" />
      {surface && isDragActive ? createPortal(<NativeChatPaneFileDropOverlay />, surface) : null}
    </>
  );
}

export function NativeChatPaneFileDropOverlay(): React.JSX.Element {
  return (
    <div data-native-chat-drop-overlay="true" className="fm-drop-overlay">
      <div className="fm-drop-card">
        <span className="fm-drop-glyph">
          <Paperclip aria-hidden />
        </span>
        <span className="fm-drop-title">Drop to attach to this chat</span>
        <span className="fm-drop-subtitle">Files are added to your message as paths the agent can read.</span>
      </div>
    </div>
  );
}
