// fire: the seam between the page and Fire for iPhone's and iPad's notifications with Fire closed (apps/ios/Sources/Notify.swift
// answers). Only that app has it, and only there is the switch shown. What is worth a notification, the computer decides
// (engine/fire_engine/phone_notify.py).
//
//   page → app  state · on · off · pressed   each answered: {on, refused}, or for pressed the number of the notification
//               the person pressed, once, or null
//   app → page  the event fire-notify: something changed there, or one was pressed
import { useEffect, useRef, useState } from 'react';

export type PhoneNotify = Readonly<{ on: boolean; refused: boolean }>;
type Door = { postMessage(word: 'state' | 'on' | 'off' | 'pressed'): Promise<unknown> };
const EVENT = 'fire-notify';
/** A chat that isn't in the list by then is not jumped to any more: the person is doing something else. */
const FIND_MS = 15_000;

const door = (): Door | undefined => typeof window === 'undefined' ? undefined
  : (window as { webkit?: { messageHandlers?: { fireNotify?: Door } } }).webkit?.messageHandlers?.fireNotify;

const read = (said: unknown): PhoneNotify | null => {
  const state = said as Partial<PhoneNotify> | null;
  return typeof state?.on === 'boolean' ? { on: state.on, refused: state.refused === true } : null;
};

/** The phone's own switch, or null where there is none: no such app, or a computer that can't send. */
export function usePhoneNotify(): [PhoneNotify | null, (on: boolean) => void] {
  const [state, setState] = useState<PhoneNotify | null>(null);
  useEffect(() => {
    const app = door();
    if (!app) return;
    let gone = false;
    let offered = false;
    const ask = () => { if (offered) void app.postMessage('state').then(said => { if (!gone) setState(read(said)); }, () => {}); };
    void fetch('/api/phone-notify').then(answer => answer.json()).then(said => { offered = said?.offered === true; ask(); }).catch(() => {});
    window.addEventListener(EVENT, ask);
    return () => { gone = true; window.removeEventListener(EVENT, ask); };
  }, []);
  return [state, on => { void door()?.postMessage(on ? 'on' : 'off').then(said => setState(read(said)), () => {}); }];
}

export type PressedChat = Readonly<{ home: string; chat: string }>;

/** A pressed notification opens its chat: `show` is asked with it, again whenever `facts` change, until it answers true.
 *  `first`: the first time it is asked. */
export function usePressedNotification(show: (chat: PressedChat, first: boolean) => boolean, facts: readonly unknown[]): void {
  const [pressed, setPressed] = useState<PressedChat & { until: number }>();
  const asked = useRef<PressedChat>();
  const showNow = useRef(show);
  showNow.current = show;
  useEffect(() => {
    const app = door();
    if (!app) return;
    const ask = async () => {
      const number = await app.postMessage('pressed');
      if (typeof number !== 'string') return;
      const answer = await fetch(`/api/phone-notify/${encodeURIComponent(number)}`);
      if (!answer.ok) return;
      const { home, chat } = await answer.json();
      if (typeof home === 'string' && typeof chat === 'string') setPressed({ home, chat, until: Date.now() + FIND_MS });
    };
    const listen = () => void ask().catch(() => {});
    // A chat on a phone that was put away isn't being looked at, though its line may stay open a while.
    const front = () => void fetch(`/api/phone-notify/${document.visibilityState === 'hidden' ? 'away' : 'front'}`,
      { method: 'POST', keepalive: true }).catch(() => {});
    listen();
    front();
    window.addEventListener(EVENT, listen);
    document.addEventListener('visibilitychange', front);
    return () => { window.removeEventListener(EVENT, listen); document.removeEventListener('visibilitychange', front); };
  }, []);
  useEffect(() => {
    if (!pressed) return;
    const first = asked.current !== pressed;
    asked.current = pressed;
    if (Date.now() > pressed.until || showNow.current(pressed, first)) setPressed(undefined);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pressed, ...facts]);
}
