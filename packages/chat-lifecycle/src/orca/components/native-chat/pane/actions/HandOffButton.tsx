// Ported from stablyai/orca @ ccd4592: src/renderer/src/components/native-chat/pane/actions/NativeChatPaneHeader.tsx
//   (the "Hand Off to Another Agent" button, lines 59-79)
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes:
//   1. Orca puts it in the focused chat's pane header, before its other actions; Fire's panes have
//      Orca's tab strip instead of that header, so it sits in the strip's actions (TabGroupPanel `actions`),
//      before the chat settings gear, and only on the focused pane, as in Orca.
//   2. The same label as its accessible name and tooltip; a native title instead of Orca's Radix tooltip;
//      the gear's button styling (an xs icon button) in our tokens; Phosphor Chats for lucide
//      MessageSquarePlus. The click stops there, as Orca's does (stopPropagation), so it is not a pane click.
//   3. PaneHandOff (Fire) bundles the button with use-native-chat-hand-off's dialog for the host.
'use client';

import type { ReactNode } from 'react';
import { Chats, CircleNotch } from '@phosphor-icons/react';
import { Tooltip } from '@elmo/ui/Tooltip';
import type { ItemView } from '@elmo/orca-client/companion-api';
import { useOffers } from '@elmo/orca-client/offers';
import { useNativeChatHandOff, type HandoffDestination, type HandoffStart } from './use-native-chat-hand-off';
import '../../../agent-session-continuation/agent-session-continuation.css';

export type NativeChatHeaderHandOff = { open: () => void; disabled: boolean; preparing?: boolean };

const HAND_OFF_LABEL = 'Hand Off to Another Agent';

export function HandOffButton({ handOff }: { handOff: NativeChatHeaderHandOff }): ReactNode {
  return (
    <Tooltip label={HAND_OFF_LABEL} side="bottom">
      <button
        type="button"
        className="fm-handoff-trigger"
        aria-label={HAND_OFF_LABEL}
        aria-busy={handOff.preparing ? true : undefined}
        disabled={handOff.disabled}
        onPointerDown={(event) => event.stopPropagation()}
        onClick={(event) => {
          event.stopPropagation();
          event.currentTarget.blur(); // a held Space goes to push-to-talk, never to this button
          handOff.open();
        }}
      >
        {handOff.preparing ? <CircleNotch className="fm-handoff-spin" aria-hidden="true" /> : <Chats aria-hidden="true" />}
      </button>
    </Tooltip>
  );
}

/** The hand-off button and its dialog for one pane's chat (render it in the focused pane's strip actions). */
export function PaneHandOff({
  sessionId,
  items,
  destination,
  onStarted,
  startRequest,
}: {
  sessionId: string | null;
  items: readonly ItemView[];
  destination?: HandoffDestination | null;
  onStarted?: (newSessionId: string) => void;
  startRequest?: HandoffStart;
}): ReactNode {
  const handOff = useNativeChatHandOff({ sessionId, items, destination, onStarted, startRequest });
  // Every layer for any app: another app's chat hands off only when that app offers hand-off.
  const canHandOff = useOffers(sessionId, 'handoff');
  if (!handOff.available || !canHandOff) return null;
  return (
    <>
      <HandOffButton handOff={{ open: handOff.open, disabled: handOff.preparing, preparing: handOff.preparing }} />
      {handOff.dialog}
    </>
  );
}
