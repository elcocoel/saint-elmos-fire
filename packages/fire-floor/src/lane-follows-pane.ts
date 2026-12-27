// Voice and typing follow the focused pane's chat: when it changes, the lane selects it.
// A window that opens with Fire restores its chats at once, and an agent app connects when it is ready, seconds later on
// a slow machine. Until then the engine doesn't know the chat and refuses it. So a chat that was refused is asked for
// once more when its app lists it; without that, the pane had no message box until another chat was opened.
// An engine that starts again (an update restarts it) has no chat picked, while the page still shows one: it is asked for
// again too, once its app is connected.
// An app can be connected and still not open a chat: after a restart Goose waits for the keyring's password first. That is
// no refusal, so the chat is asked for until the app has answered.
import { useEffect, useRef, useState } from 'react';

/** The pause before a chat is asked for again whose app hasn't answered yet; the engine waited some seconds for it already. */
const AGAIN_MS = 1000;

export function useLaneFollowsPane({ connected, lane, listed, ready, app, startedAgain, select }: {
  /** The focused pane's chat. */
  connected: string | null;
  /** The chat the lane is on. */
  lane: string | null;
  /** The picked app's tree lists `connected`. */
  listed: boolean;
  /** The engine can be asked (with Orca live: its connection is up). */
  ready: boolean;
  /** The app of `connected` is connected. */
  app: boolean;
  /** How often the engine came back with no chat picked (useEngineStartedAgain). */
  startedAgain: number;
  /** True: the app of the chat hasn't answered yet. */
  select: (sessionId: string) => Promise<boolean>;
}): void {
  const now = useRef({ lane, startedAgain, select });
  now.current = { lane, startedAgain, select };
  const [asked, setAsked] = useState<string | null>(null); // the chat last asked for, once it was answered
  const [waits, setWaits] = useState<{ chat: string } | null>(null); // the chat whose app hasn't answered yet
  const asking = useRef<string | null>(null);
  const answered = useRef(startedAgain); // the engine's last start a chat was asked for after
  const ask = useRef((sessionId: string) => {
    if (asking.current === sessionId) return;
    asking.current = sessionId;
    answered.current = now.current.startedAgain;
    setWaits(null);
    void now.current.select(sessionId).then((unanswered) => {
      if (unanswered) setWaits({ chat: sessionId });
    }).finally(() => {
      if (asking.current === sessionId) asking.current = null;
      setAsked(sessionId);
    });
  }).current;
  useEffect(() => {
    if (connected && ready && connected !== now.current.lane) ask(connected);
  }, [connected, ready, ask]);
  useEffect(() => {
    if (connected && ready && listed && asked === connected && connected !== now.current.lane) ask(connected);
  }, [connected, ready, listed, asked, ask]);
  useEffect(() => {
    if (!waits || waits.chat !== connected || !ready || connected === lane) return undefined;
    const again = setTimeout(() => ask(waits.chat), AGAIN_MS);
    return () => clearTimeout(again);
  }, [waits, connected, ready, lane, ask]);
  useEffect(() => {
    // `lane` says the last chat for a moment after the start is known: it waits for that to go.
    if (answered.current === startedAgain || lane || !connected || !ready || !app || !listed) return;
    answered.current = startedAgain;
    ask(connected);
  }, [connected, lane, ready, app, listed, startedAgain, ask]);
}
