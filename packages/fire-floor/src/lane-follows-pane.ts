// Voice and typing follow the focused pane's chat: when it changes, the lane selects it.
// A window that opens with Fire restores its chats at once, and an agent app connects when it is ready, seconds later on
// a slow machine. Until then the engine doesn't know the chat and refuses it. So a chat that was refused is asked for
// once more when its app lists it; without that, the pane had no message box until another chat was opened.
import { useEffect, useRef, useState } from 'react';

export function useLaneFollowsPane({ connected, lane, listed, ready, select }: {
  /** The focused pane's chat. */
  connected: string | null;
  /** The chat the lane is on. */
  lane: string | null;
  /** The picked app's tree lists `connected`. */
  listed: boolean;
  /** The engine can be asked (with Orca live: its connection is up). */
  ready: boolean;
  select: (sessionId: string) => Promise<void>;
}): void {
  const now = useRef({ lane, select });
  now.current = { lane, select };
  const [asked, setAsked] = useState<string | null>(null); // the chat last asked for, once it was answered
  const ask = useRef((sessionId: string) => { void now.current.select(sessionId).finally(() => setAsked(sessionId)); }).current;
  useEffect(() => {
    if (connected && ready && connected !== now.current.lane) ask(connected);
  }, [connected, ready, ask]);
  useEffect(() => {
    if (connected && ready && listed && asked === connected && connected !== now.current.lane) ask(connected);
  }, [connected, ready, listed, asked, ask]);
}
