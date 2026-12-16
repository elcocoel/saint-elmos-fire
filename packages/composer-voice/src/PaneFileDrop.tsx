// fire host file: Orca's pane drop on every chat pane.
//   - The whole pane takes a drop of files, with Orca's overlay ("Drop to attach to this chat"), as Orca's chat pane
//     does (NativeChatPaneFileDropSurface.tsx, ported under orca/); the files go into Orca's store through the
//     engine, the same intake as the `+` and paste (ComposerAttachments.tsx `attachFiles`): a pending chip at once,
//     then the stored file in that chat's draft.
//   - A drop on a pane that isn't the focused one focuses it first (a deliberate act on that pane; Orca
//     attaches per pane), which brings its composer, then attaches to its chat. The other chat's draft is untouched.
//   - An empty pane takes no drop. Fire's form keeps its own (dormant) drop handler; the pane's owner takes a file
//     drop first in the capture phase, so that handler never sees one.
'use client';

import { useCallback, useLayoutEffect, useMemo, useRef } from 'react';
import { useChatLifecycle } from '@elmo/chat-lifecycle/lifecycle-context';
import { useOffers } from '@elmo/orca-client/offers';
import { attachFiles, fileIntake, type DraftAttachment } from './ComposerAttachments';
import { NativeChatPaneFileDropSurface } from './orca/components/native-chat/attachments/intake/NativeChatPaneFileDropSurface';
import type { NativeChatPaneDropClaim } from './orca/components/native-chat/attachments/intake/native-chat-pane-file-drop';

type DropHost = Readonly<{
  focused: boolean;
  onFocus?: () => void;
  onSettled: (sessionId: string, attachment: DraftAttachment) => void;
  notify: (text: string) => void;
}>;

/** A pane's claim on drops: its chat, focused first if it isn't, then the files into that chat (none for an empty pane). */
export function paneDropClaim(
  sessionId: string | null,
  host: () => DropHost,
  attach: typeof attachFiles = attachFiles,
): NativeChatPaneDropClaim | null {
  if (!sessionId) return null;
  return {
    destinationKey: sessionId,
    disabled: false,
    // Captured at the drop: these files belong to this pane's chat, whatever is focused when they land.
    captureExternalDrop: () => async (files) => {
      const now = host();
      if (!now.focused) now.onFocus?.();
      attach(sessionId, files.map(fileIntake), now.onSettled, now.notify);
    },
  };
}

export function PaneFileDrop({
  sessionId,
  focused,
  onFocus,
  onSettled,
}: {
  /** The pane's chat; null is an empty pane. */
  sessionId: string | null;
  focused: boolean;
  /** Focus this pane (the voice and typing move to its chat). */
  onFocus?: () => void;
  /** A stored file joins its chat's draft (the VM's addDraftAttachment). */
  onSettled: (sessionId: string, attachment: DraftAttachment) => void;
}) {
  const lifecycle = useChatLifecycle();
  const notify = useCallback((text: string) => lifecycle?.notify?.(text), [lifecycle]);
  const latest = useRef<DropHost>({ focused, onFocus, onSettled, notify });
  useLayoutEffect(() => {
    latest.current = { focused, onFocus, onSettled, notify };
  });
  // Every layer for any app: files drop into another app's chat only when that app takes attachments.
  const canAttach = useOffers(sessionId, 'attachmentUpload');
  const claim = useMemo(() => (canAttach ? paneDropClaim(sessionId, () => latest.current) : null), [sessionId, canAttach]);
  return <NativeChatPaneFileDropSurface claim={claim} onNotice={notify} />;
}
