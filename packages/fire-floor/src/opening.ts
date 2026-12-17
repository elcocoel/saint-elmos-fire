// Fire opens on its splash (the shell's own window over this page) and shows a window that works. The engine keeps it up
// until the app of the chat on screen is connected (fire_engine/opening.py); the page keeps it for the last moment,
// until that chat has its name, its words and its message box. The shells ask fire-splash/door-probe.js whether the page
// has painted, and the probe waits until __fireSplashBackdropPendingUntil: a time, not a switch, so the splash goes then
// even when this page fails or the engine falls silent. Only the page a launch loads has it, for at most the engine's
// milliseconds; a reload, a chat switch and an app that comes back never do.
import { useEffect } from 'react';

type Held = { __fireSplashBackdropPendingUntil?: number };

/** Before the first paint: the splash stays for as long as the engine allows this page (`<meta name="fire-opening">`). */
export function holdSplash(doc: Pick<Document, 'querySelector'> = document, win: Held = window as Held, now = Date.now()): void {
  const ms = Number(doc.querySelector('meta[name="fire-opening"]')?.getAttribute('content'));
  if (ms > 0) win.__fireSplashBackdropPendingUntil = now + ms;
}

/** The window works: the splash may go. */
export function showWindow(win: Held = window as Held): void {
  if (win.__fireSplashBackdropPendingUntil) win.__fireSplashBackdropPendingUntil = 0;
}

/** A chat opens with its words a moment after the engine took it; one that has none is empty after this. */
export const WORDS_MS = 600;

export type OnScreen = Readonly<{
  /** Setup is over the window. */
  setup: boolean;
  /** The picked app's chats are listed. */
  listed: boolean;
  /** The chat in the focused pane; null: none. */
  chat: string | null;
  /** It has its name (its app lists it). */
  named: boolean;
  /** The chat the message box is on. */
  lane: string | null;
  /** Its words are here. */
  words: boolean;
}>;

/** What the splash still waits for: nothing ('now'), the words of a chat that may have none ('words'), or more. */
export function windowWaits(on: OnScreen): 'now' | 'words' | 'more' {
  if (on.setup) return 'now';
  if (!on.listed) return 'more';
  if (!on.chat) return 'now';
  if (!on.named || on.lane !== on.chat) return 'more';
  return on.words ? 'now' : 'words';
}

export function useOpening(on: OnScreen): void {
  const waits = windowWaits(on);
  useEffect(() => {
    if (waits === 'more') return;
    if (waits === 'now') { showWindow(); return; }
    const timer = setTimeout(() => showWindow(), WORDS_MS);
    return () => clearTimeout(timer);
  }, [waits]);
}
