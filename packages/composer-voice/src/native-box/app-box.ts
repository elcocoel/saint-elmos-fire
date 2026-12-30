// fire: the seam between the page and Fire for iPhone's and iPad's own message box. It is the box there unless Settings turns it off.
//
// The page keeps everything it has today: the draft, the chat it belongs to, the voice and the sending. The app draws a
// message box and voice controls over the page's place for them and edits the page's draft through here. So turning it
// off, an app from before it, a page from before it, or any other browser all leave today's box as it was.
//
// Who says what (apps/ios/Sources/BoxBridge.swift answers; both lists are closed):
//   page → app  hello · show · open · words · away · hide · place · look · state · level · covered · blur · keys · stay
//              (words, open: `tail` is where the dictated words stand that may still change, or null)
//   page → app  layout: which of the two layouts the page chose for the app's room (@elmo/side-pane/phone)
//   app → page  room: how much room its window has, whatever the keyboard covers · hello · ready · words · caret · send · return · paste · orb · hold · mode · permission · press · typing · touch · again · keep · file · key
// The page asks for the box (show); the app makes it and says how high it is, and whether the chat runs on under it (ready); only then does the page give up
// its own, and the app shows its box once the page has said where (place). Two boxes are never drawn, nor none.
//
// In the tablet's layout (`pad`: an iPad, a folding phone when it is open) there are panes, and a real keyboard. The box stands in the pane in front: place says where that pane
// is and how wide, and what a wide one keeps free beside the chat's words. Fire's shortcuts (keys) are the page's while the
// app's field has the keyboard: the app passes them on (key). A finger on another pane takes the box there and the keyboard with it (stay). The app answers there only a page that says `panes`.
// The layout can change under a message half written: the box, its words and its keyboard stay, only where it stands is told anew.
import { useSyncExternalStore } from 'react';
import { appSaysRoom, phoneNow, watchLayout } from '@elmo/side-pane/phone';
import { setAppTyping } from '@elmo/side-pane/typing-motion';

import type { WordsNews } from './words-link';

/** The bridge's version. An app or a page that speaks another leaves today's box in place. */
export const BOX_VERSION = 1;
const KEY = 'fire.message-box.v1';

export type Caret = [start: number, end: number];
export type AppWord =
  | { word: 'hello'; v: number; pad?: boolean }
  | { word: 'room'; width: number; height: number; low: boolean }
  | { word: 'ready'; height: number; under?: boolean }
  | ({ word: 'words'; doc: number; caret: Caret } & WordsNews)
  | { word: 'caret'; doc: number; n: number; seen: number; caret: Caret }
  | { word: 'send'; doc: number }
  | { word: 'return'; doc: number; shift?: boolean }
  | { word: 'key'; doc: number; code: string; key: string; meta: boolean; ctrl: boolean; alt: boolean; shift: boolean }
  | { word: 'paste'; doc: number; text: string }
  | { word: 'orb' }
  | { word: 'hold'; now: 'down' | 'up' | 'cancel' }
  | { word: 'mode'; mode: string }
  | { word: 'permission'; id?: string }
  | { word: 'press'; what: 'stop' | 'quiet' | 'model' | 'voice' | 'speaker' | 'settings' | 'id' }
  | { word: 'typing'; on: boolean; up?: boolean }
  | { word: 'touch' }
  | { word: 'again' }
  | { word: 'keep'; chat: string; text: string; sent: boolean }
  | { word: 'file'; id: string; chat: string; name: string; type: string; part: string; last: boolean };

type PageWord = { word: 'hello' | 'show' | 'open' | 'words' | 'away' | 'hide' | 'place' | 'look' | 'state' | 'level' | 'covered' | 'blur' | 'keys' | 'stay' } & Record<string, unknown>;
interface Door { postMessage(word: PageWord): void }

const door = (): Door | undefined =>
  typeof window === 'undefined' ? undefined
    : (window as { webkit?: { messageHandlers?: { fireBox?: Door } } }).webkit?.messageHandlers?.fireBox;

export const toApp = (word: PageWord): void => { try { door()?.postMessage(word); } catch { /* the app let go of the page */ } };

export interface BoxNow {
  /** The app has a box of its own that this page can work with. */
  offered: boolean;
  /** It is on: unless the user turned it off. */
  chosen: boolean;
  /** The app's box stands in for the page's: how high it is, or null while the page's own is there. */
  height: number | null;
  /** It is glass: the chat runs on under it. */
  under: boolean;
  /** The layout is the tablet's: the box stands in a pane, and the keys of a real keyboard are passed on. */
  pad: boolean;
}

const chosenBefore = (): boolean => { try { return localStorage.getItem(KEY) !== 'page'; } catch { return true; } };
let now: BoxNow = { offered: false, chosen: false, height: null, under: false, pad: false };
const listeners = new Set<() => void>();
function set(change: Partial<BoxNow>): void {
  now = { ...now, ...change };
  if (typeof document !== 'undefined') document.documentElement.toggleAttribute?.('data-app-box', now.height !== null);
  for (const listener of [...listeners]) listener();
}
export const boxNow = (): BoxNow => now;
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export const useBoxNow = (): BoxNow => useSyncExternalStore(subscribe, boxNow, boxNow);

/** The pane in front, as the app's box works it. */
export interface BoxFront {
  /** Opens this chat's words in the app's box. */
  open: () => void;
  hear: (word: AppWord) => void;
}
let front: BoxFront | null = null;
let leaving: ReturnType<typeof setTimeout> | undefined;
/** A chat that gives way to the next is gone for less than this; after it the app's box goes. */
export const LEAVE_MS = 700; // ui-gate-ok: a wait for the next chat, not a drawn duration

/** This pane's message box is in front. Returns the way out. */
export function takeFront(mine: BoxFront): () => void {
  clearTimeout(leaving);
  front = mine;
  if (now.height === null) toApp({ word: 'show' });
  else mine.open();
  return () => {
    if (front !== mine) return;
    front = null;
    toApp({ word: 'away' });
    clearTimeout(leaving);
    leaving = setTimeout(end, LEAVE_MS);
  };
}

/** The page's own box is back, at once. */
function end(): void {
  clearTimeout(leaving);
  toApp({ word: 'hide' });
  setAppTyping(false);
  if (now.height !== null) set({ height: null });
}

/** Chooses the message box: the app's own, or today's. The draft is the page's either way. */
export function chooseAppBox(on: boolean): void {
  try { if (on) localStorage.removeItem(KEY); else localStorage.setItem(KEY, 'page'); } catch { /* storage can be blocked: for this visit */ }
  if (!on) end();
  set({ chosen: on });
}

/** A file comes in parts, as base64: each part decodes by itself. */
const files = new Map<string, { parts: BlobPart[] }>();
function part(word: Extract<AppWord, { word: 'file' }>): File | null {
  const held = files.get(word.id) ?? { parts: [] };
  files.set(word.id, held);
  const raw = atob(word.part);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  held.parts.push(bytes);
  if (!word.last) return null;
  files.delete(word.id);
  return new File(held.parts, word.name, { type: word.type });
}
/** What takes a whole file, and the words of a chat that isn't in front: the window's, whichever pane is in front. */
export interface BoxKeeper {
  attach: (chat: string, file: File) => void;
  keep: (chat: string, text: string, sent: boolean) => void;
  late: (word: Extract<AppWord, { word: 'words' }>) => void;
}
let keeper: BoxKeeper | null = null;
export const setBoxKeeper = (next: BoxKeeper): void => { keeper = next; };

/** An app from before it said its room stays what it called itself in `hello`. */
function follow(): void {
  const pad = !phoneNow();
  if (appSaysRoom() && pad !== now.pad) set({ pad });
}

function hear(event: Event): void {
  const word = (event as CustomEvent<AppWord>).detail;
  switch (word?.word) {
    case 'room': break; // the layout's (follow)
    case 'hello': set({ offered: word.v === BOX_VERSION, chosen: chosenBefore(), pad: appSaysRoom() ? !phoneNow() : !!word.pad }); break;
    case 'ready':
      if (!now.offered || !now.chosen) break;
      if (now.height === null) {
        if (!front) break;
        set({ height: word.height, under: !!word.under });
        front.open();
      } else if (word.height !== now.height) set({ height: word.height });
      break;
    case 'typing': setAppTyping(word.on, word.up); break;
    case 'file': { const file = part(word); if (file) keeper?.attach(word.chat, file); break; }
    case 'keep': keeper?.keep(word.chat, word.text, word.sent); break;
    case 'words': if (front) front.hear(word); else keeper?.late(word); break;
    default: if (word) front?.hear(word);
  }
}

if (door() && typeof window.addEventListener === 'function') {
  window.addEventListener('fire:box', hear);
  watchLayout(follow);
  toApp({ word: 'hello', v: BOX_VERSION, panes: true, rooms: true });
}
