// fire: the one answer to "the phone's layout or the tablet's", for the page and for Fire's app around it.
//
// It comes from the room there is, and is asked again whenever that changes. A touch screen that can't hover, in a room
// as narrow as a phone's or as low as a phone's on its side, has the phone's layout; any other touch screen has the
// tablet's; a Mac's window, however narrow, is neither (it hovers, with a fine pointer), so the desktop stays exactly as
// it is. The page marks itself `html[data-phone]`; every phone-only rule, in any package, keys on that mark and nothing else.
//
// The page can't measure the room by itself. The on-screen keyboard shortens it (the iOS app keeps the keyboard's region,
// and the page asks for interactive-widget=resizes-content): a maximised iPad with the full keyboard up is 633 points
// tall, a phone's height. And the iPad's app keeps the clock's band to itself, so a layout read from the page's height
// would change that height, and with it the layout. So Fire's app says how much room its window has (`room`, the message
// box's bridge, @elmo/composer-voice/native-box/app-box.ts; apps/ios/Sources/Typing.swift), whatever the keyboard does,
// and hears which layout the page chose for it (`layout`); the app's own pieces follow that. A window on a big screen can
// be low too (an iPad's, made small): the app says whether iOS itself calls its height compact, as it does for a phone on
// its side, folding ones included. Where no app says (a browser, an app from before it), the screen's short side stands
// in for the height, as the keyboard leaves it alone.
import { useLayoutEffect, useSyncExternalStore } from 'react';

import { TOUCH_QUERY } from '@elmo/ui/client-platform';

/** A touch screen that can't hover: an iPhone or an iPad, never a Mac. */
export { TOUCH_QUERY } from '@elmo/ui/client-platform';
/** A window as narrow as a phone. */
export const NARROW_QUERY = '(max-width: 40rem)'; // ui-gate-ok: a media query cannot read a token
/** The same edge in CSS pixels, for the app's room and the screen's short side (a media query's rem is the initial 16px). */
export const PHONE_EDGE = 640; // ui-gate-ok: a screen measure in CSS pixels, the 40rem above

/** The app's word: its window, whatever the keyboard covers of it. */
export interface Room {
  width: number;
  height: number;
  /** iOS calls its height compact: a phone on its side, never an iPad's window. */
  low: boolean;
  /** A folding phone's clock, camera and battery, where they stand along one side of the screen, or in its corner. Not there on any other iPhone or an iPad. */
  strip?: { side: 'left' | 'right';
    /** They stand in the corner at the top right alone, and not along the side. */
    top?: boolean;
    /** How wide they are, and how far down from the top they reach. */
    wide?: number; high?: number;
    /** The camera alone, along a side: how far in from that side it reaches, and how far down (0 where it is at the bottom). */
    camera?: { wide: number; high: number };
    /** What the rounded corners at the top left and right ask of a button there, down or sideways. */
    left: number; right: number };
}

export interface PhoneFacts {
  touch: boolean;
  narrow: boolean;
  /** The height that counts: the app's room where iOS calls that low, else the screen's short side; null where neither says. */
  short: number | null;
}

/** Whether these facts make a phone. The page's own height is not one of them: the keyboard changes it. */
export const isPhone = ({ touch, narrow, short }: PhoneFacts): boolean =>
  touch && (narrow || (short != null && short > 0 && short <= PHONE_EDGE));

let room: Room | null = null;
/** Whether Fire's app says how much room there is, and so follows the page's layout. */
export const appSaysRoom = (): boolean => room !== null;

function facts(): PhoneFacts | null {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return null;
  const touch = window.matchMedia(TOUCH_QUERY).matches;
  if (room) return { touch, narrow: room.width <= PHONE_EDGE, short: room.low ? room.height : null };
  const screen = (window as { screen?: { width?: number; height?: number } }).screen;
  const short = screen && screen.width && screen.height ? Math.min(screen.width, screen.height) : null;
  return { touch, narrow: window.matchMedia(NARROW_QUERY).matches, short };
}

/** Whether the page has the phone's layout now. */
export const phoneNow = (): boolean => { const now = facts(); return now != null && isPhone(now); };
const phoneWidthNow = () => { const now = facts(); return now != null && isPhone(now) && now.narrow; };

/** Marks where the system's signs stand (shell.css): along one side, `html[data-side-strip]`, or in the corner at the top
 *  right and nowhere else, `html[data-top-signs]`. Without a mark that side, or the whole top, is left free. */
function markStrip(strip: Room['strip']): void {
  const root = document.documentElement;
  const top = strip?.top === true;
  const said = {
    '--fm-curve': Math.max(Number(strip?.left) || 0, Number(strip?.right) || 0), // one for every corner, however it is held
    '--fm-signs-wide': strip?.wide, '--fm-signs-high': strip?.high,
    '--fm-camera-wide': strip?.camera?.wide ?? strip?.wide, '--fm-camera-high': strip?.camera?.high ?? strip?.high, // an app from before it says all of the signs
  };
  for (const [name, much] of Object.entries(said)) {
    if (strip) root.style.setProperty(name, `${Number(much) || 0}px`);
    else root.style.removeProperty(name);
  }
  if (top) root.setAttribute('data-top-signs', '');
  else root.removeAttribute('data-top-signs');
  if (strip && !top) root.setAttribute('data-side-strip', strip.side);
  else root.removeAttribute('data-side-strip');
}

const listeners = new Set<() => void>();
let told: boolean | null = null;
/** The room changed, or may have. The app hears of another layout before anything of the page's is drawn or said in it. */
function look(): void {
  if (room) {
    const phone = phoneNow();
    if (phone !== told) {
      told = phone;
      (window as { webkit?: { messageHandlers?: { fireBox?: { postMessage(word: object): void } } } })
        .webkit?.messageHandlers?.fireBox?.postMessage({ word: 'layout', layout: phone ? 'phone' : 'pad' });
    }
  }
  for (const listener of [...listeners]) listener();
}

// The app's word can come before anything is drawn, so it is heard from the first moment.
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('fire:box', (event) => {
    const said = (event as CustomEvent<{ word?: string } & Partial<Room>>).detail;
    if (said?.word !== 'room' || !(Number(said.width) > 0) || !(Number(said.height) > 0)) return;
    room = { width: Number(said.width), height: Number(said.height), low: said.low === true };
    const strip = said.strip;
    markStrip(strip?.side === 'left' || strip?.side === 'right' ? strip : undefined);
    look();
  });
}

let unwatch: (() => void) | null = null;
function watch(): () => void {
  // Every change of size, not only one that crosses an edge: a folding phone opened on its side stays wider than one all
  // the way, and only its screen's short side says that it is another screen.
  window.addEventListener?.('resize', look);
  const lists = typeof window.matchMedia === 'function' ? [window.matchMedia(TOUCH_QUERY), window.matchMedia(NARROW_QUERY)] : [];
  for (const list of lists) list.addEventListener('change', look);
  return () => {
    window.removeEventListener?.('resize', look);
    for (const list of lists) list.removeEventListener('change', look);
  };
}

/** Hears of every look at the room, whether or not the layout is another. Returns the way out. */
export function watchLayout(listener: () => void): () => void {
  if (!listeners.size) unwatch = watch();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (!listeners.size) { unwatch?.(); unwatch = null; }
  };
}
const useFacts = (read: () => boolean): boolean => useSyncExternalStore(watchLayout, read, () => false);

/** Whether the page is on a phone held upright (or in as narrow a window): one column, in CSS
 *  `@media (max-width: 40rem)` with `:root[data-phone]`. A phone on its side has room for two. */
export const usePhoneWidth = (): boolean => useFacts(phoneWidthNow);

function useMark(name: string, on: boolean): void {
  useLayoutEffect(() => {
    const root = typeof document === 'undefined' ? null : document.documentElement;
    if (!root || typeof root.setAttribute !== 'function') return; // a renderer test's stand-in document
    if (on) root.setAttribute(name, '');
    else root.removeAttribute(name);
  }, [name, on]);
}

/** Whether the page has the phone's layout; marks `html[data-phone]` before the first paint and follows the room. */
export function usePhone(): boolean {
  const phone = useFacts(phoneNow);
  useMark('data-phone', phone);
  return phone;
}
