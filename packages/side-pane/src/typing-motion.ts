// fire: on a phone, the message box and the keyboard move as one, and the chat lets the keyboard go.
//
// In Fire for iPhone the app keeps the page at its full height while the keyboard moves and says where it is going
// (`fire:typing`, apps/ios/Sources/Typing.swift). The page then has three layouts: at rest; typing (the space above the
// keyboard, without the voice controls, the folder line and the usage line); and, while the keyboard moves, the one at
// rest again, with the message box's block and the chat carried from where they were to where they will be by one
// transform, on the keyboard's own curve. So the voice controls leave under the keyboard and come back from under it, and
// nothing is laid out again on the way. When it is still, the page takes the layout it arrived at and tells the app,
// which gives it that height; the swap changes no pixel.
// The voice bar over the box shrinks away in the same movement: the block's top edge, and the chat's words with it, go that
// much less far than the box, which slides over the bar.
// The chat: at its newest words, those keep their distance to the message box; scrolled up, it keeps its place. Under a
// finger, or still gliding from one, its scroll is the finger's: the words are carried, and the scroll takes over what they
// moved once the chat is still.
//
// Safari and an older app have no such word: there the field's focus still puts the controls away (composer-fit.css).
import { useLayoutEffect } from 'react';

import { reducedMotionQuery } from '@elmo/ui/reduced-motion';
import { KEYBOARD_MIN, markKeyboard, setAppField, setKeyboardLed } from './keyboard';

const FIELD = '.se-composer-textarea';
const FIELDS = 'textarea, input, [contenteditable]';
const CHAT = '.fm-transcript-viewport';
/** The message box's block, with the voice bar at its top. */
const DOCK = '.se-control-dock';
/** How near its foot a chat counts as showing its newest words (follow-the-foot.ts FOOT_THRESHOLD_PX). */
const FOOT = 64; // ui-gate-ok: a scroll distance in CSS pixels, not a drawn size
/** The keyboard's own curve, as it moves in the iOS Simulator. */
const CURVE = 'cubic-bezier(.38, .7, .125, 1)'; // ui-gate-ok: the system keyboard's, to move with it
/** A finger that went this far down the chat puts the keyboard away; one that moved less has tapped. */
const DRAG = 16; // ui-gate-ok: a finger's travel in CSS pixels
const TAP = 10; // ui-gate-ok: a finger's travel in CSS pixels
const TAP_MS = 400; // ui-gate-ok: a longer press selects text
/** No scroll for this long: the chat is still. */
const STILL_MS = 120; // ui-gate-ok: a wait, not a drawn duration
/** A finger going down the chat has let the keyboard go; the chat may still be gliding when the keyboard begins to leave. */
let dragged = false;

/** What a tap in the chat may have been meant for. */
const OWN_TAP = 'a, button, input, textarea, select, summary, label, video, audio, [role="button"], [role="link"], [tabindex], [contenteditable]';

export interface KeyboardMove {
  /** The keyboard's height over the page when it is there; 0 when it goes. */
  keyboard: number;
  /** The page's full height. */
  full: number;
  duration: number;
  /** When it began (Date.now()). */
  at: number;
}

export interface ScrollPlace { top: number; fromFoot: number }

/** Where the chat's scroll goes in a viewport of another height: at the newest words it keeps its distance to the foot. */
export function keptPlace(was: ScrollPlace, most: number): number {
  return was.fromFoot <= FOOT ? Math.max(0, most - was.fromFoot) : Math.min(was.top, most);
}

const post = (word: 'lead' | 'follow' | 'still'): void => handler()?.postMessage(word);
const handler = () => (window as { webkit?: { messageHandlers?: { fireTyping?: { postMessage(word: string): void } } } })
  .webkit?.messageHandlers?.fireTyping;

const appBox = () => (window as { webkit?: { messageHandlers?: { fireBox?: { postMessage(word: { word: 'blur' }): void } } } })
  .webkit?.messageHandlers?.fireBox;

const inChat = (node: EventTarget | null): HTMLElement | null => (node instanceof Element ? node.closest<HTMLElement>(CHAT) : null);
/** The app's own message box has the keyboard (Fire for iPhone's, @elmo/composer-voice/native-box): the page's field stands for it. */
let appTyping = false;
let ledAgain: (() => void) | null = null;
export function setAppTyping(on: boolean, up?: boolean): void {
  appTyping = on;
  setAppField(on, up); // on an iPad the page is resized over the keyboard, and marks it (keyboard.ts)
  if (on) ledAgain?.();
}
const typingNow = (): HTMLElement | null => {
  if (appTyping) return document.querySelector<HTMLElement>(`[data-tab-group-id][data-focused] ${FIELD}`);
  const field = document.activeElement;
  return field instanceof HTMLElement && field.matches(FIELD) ? field : null;
};
/** Lets the keyboard go. */
const stopTyping = (): void => {
  if (appTyping) appBox()?.postMessage({ word: 'blur' });
  else typingNow()?.blur();
};

/** The app's keyboard, followed by the page. Returns the way out. */
function followApp(): () => void {
  let pane: HTMLElement | null = null;
  let motions: Animation[] = [];
  let arrive: (() => void) | null = null;
  let waiting = 0;
  let finger = false;
  /** Another field than the message box has the keyboard. */
  let other = false;
  /** Ends what carries the words of a chat that was under a finger. */
  let settle: (() => void) | null = null;
  // As high as the window's own height (100dvh), so that can be read without laying the window out again.
  const ruler = document.createElement('div');
  ruler.style.cssText = 'position: fixed; top: 0; width: 0; height: 100dvh; visibility: hidden; pointer-events: none';

  const shell = () => document.querySelector<HTMLElement>('.fm-shell');
  const chat = () => pane?.querySelector<HTMLElement>(CHAT) ?? null;
  const place = (view: HTMLElement): ScrollPlace =>
    ({ top: view.scrollTop, fromFoot: view.scrollHeight - view.scrollTop - view.clientHeight });

  /** The layout for a keyboard of this height, with the chat's scroll where it belongs in it. */
  const lay = (keyboard: number, full: number, was: ScrollPlace | null) => {
    const root = shell();
    if (root) root.style.height = `${full - keyboard}px`;
    markKeyboard(keyboard >= KEYBOARD_MIN);
    const view = chat();
    if (view && was) view.scrollTop = keptPlace(was, view.scrollHeight - view.clientHeight);
  };
  /**
   * The layout at rest under a chat that a finger is moving: its scroll is left alone, with room at its foot for as far
   * as the words are to be carried. Returns that distance.
   */
  const layUnderFinger = (full: number, view: HTMLElement, was: ScrollPlace): number => {
    const words = view.lastElementChild as HTMLElement | null;
    if (!words) return 0;
    const own = parseFloat(getComputedStyle(words).marginBottom) || 0;
    words.style.marginBottom = `${own + full}px`;
    // Laid out now: the chat is a size container, and would take its new height before its words take their room, and scroll.
    void view.scrollHeight;
    lay(0, full, null);
    const shift = was.top - keptPlace(was, Math.max(0, view.scrollHeight - full - view.clientHeight));
    words.style.marginBottom = shift > 0 ? `${own + shift}px` : '';
    return shift;
  };
  /** Once the finger is up and the chat is still, its scroll takes over the distance the words were carried. */
  const whenStill = (view: HTMLElement, shift: number, carried: Animation[]) => {
    const words = [...view.children] as HTMLElement[];
    let timer = 0;
    let top = false;
    const end = () => {
      settle = null;
      clearTimeout(timer);
      view.removeEventListener('scroll', later);
      document.removeEventListener('touchend', later);
      document.removeEventListener('touchcancel', later);
      const now = view.scrollTop;
      carried.forEach((motion) => motion.cancel());
      words.forEach((node) => { node.style.transform = ''; });
      words.at(-1)?.style.removeProperty('margin-bottom');
      view.scrollTop = Math.max(0, now - shift);
    };
    const later = () => {
      // Near the chat's beginning there is less above the words than they were carried: they stop where it begins.
      if (motions.length === 0 && (top || view.scrollTop < shift)) {
        top = true;
        carried.forEach((motion) => motion.cancel());
        const drawn = Math.max(0, Math.min(shift, view.scrollTop));
        words.forEach((node) => { node.style.transform = `translateY(${drawn}px)`; });
      }
      clearTimeout(timer);
      timer = window.setTimeout(() => { if (finger || motions.length > 0) later(); else end(); }, STILL_MS);
    };
    view.addEventListener('scroll', later, { passive: true });
    document.addEventListener('touchend', later, { passive: true });
    document.addEventListener('touchcancel', later, { passive: true });
    settle = end;
    later();
  };
  /** The message box's block, the light over it, and the chat's own words. */
  const parts = () => {
    const view = chat();
    const field = pane?.querySelector(FIELD) ?? null;
    let side: Element | null = view; // the chat's side of the column both stand in
    while (side?.parentElement && !side.parentElement.contains(field)) side = side.parentElement;
    const dock = [...side?.parentElement?.children ?? []].filter((node): node is HTMLElement => node !== side && node instanceof HTMLElement);
    const light = pane?.querySelector<HTMLElement>('.fm-working-light');
    return { dock: light ? [light, ...dock] : dock, words: view ? [...view.children] as HTMLElement[] : [] };
  };
  const spots = () => {
    const view = chat();
    return { box: pane?.querySelector(FIELD)?.getBoundingClientRect().bottom ?? 0,
      edge: pane?.querySelector(DOCK)?.getBoundingClientRect().top ?? 0,
      words: view?.lastElementChild?.getBoundingClientRect().top ?? 0 };
  };
  /** Gives the window its own height back once that is what the app gave the page: 100dvh follows a frame or two behind. */
  const release = (height: number, frames = 60) => {
    cancelAnimationFrame(waiting);
    if (frames > 0 && Math.abs(ruler.offsetHeight - height) > 1) {
      waiting = requestAnimationFrame(() => release(height, frames - 1));
      return;
    }
    const root = shell();
    if (root) root.style.height = '';
  };
  const stop = () => { motions.forEach((motion) => motion.cancel()); motions = []; };

  const move = ({ keyboard, full, duration, at }: KeyboardMove) => {
    const field = typingNow();
    if (field) pane = field.closest('[data-tab-group-id]');
    if (!pane?.isConnected) pane = document.querySelector('[data-tab-group-id][data-focused]');
    settle?.();
    const view = chat();
    const from = spots();
    stop();
    const was = view && place(view);
    const textBox = pane?.querySelector<HTMLElement>(FIELD);
    const still = reducedMotionQuery().matches || duration <= 0;
    const under = (finger || dragged) && keyboard === 0 && view && was && !still ? layUnderFinger(full, view, was) : null;
    if (under === null) lay(keyboard, full, was);
    dragged = false;
    const to = spots();
    arrive = () => {
      arrive = null;
      textBox?.style.removeProperty('caret-color');
      const now = view && place(view);
      stop();
      if (keyboard > 0) lay(keyboard, full, now);
      post('still');
      // While typing the height stays written: the app's next, taller page is here before its word about the keyboard.
      if (keyboard === 0) release(full);
    };
    if (!view || still) { arrive(); return; }
    if (keyboard > 0) lay(0, full, was);
    const base = spots();
    const { dock, words } = parts();
    textBox?.style.setProperty('caret-color', 'transparent'); // iOS draws the caret itself, and not where the box is on its way
    const left = Math.max(duration / 2, duration - Math.max(0, Date.now() - at)); // it has already begun
    const carry = (nodes: HTMLElement[], start: number, end: number, over: boolean): Animation[] => nodes.map((node) => {
      if (over) motions.push(node.animate([{ zIndex: 3 }, { zIndex: 3 }], { duration: left, fill: 'both' }));
      return node.animate(
        [{ transform: `translateY(${start}px)` }, { transform: `translateY(${end}px)` }],
        { duration: left, easing: CURVE, fill: 'both' });
    });
    motions.push(...carry(dock, from.edge - base.edge, to.edge - base.edge, true));
    // The voice bar: what stands under it slides over it, on the block's own surface, by as much as the bar gives up.
    const bar = pane?.querySelector<HTMLElement>(`${DOCK} [data-widget='status-bar']`);
    const block = bar?.closest(DOCK);
    const over = (spot: typeof base) => (spot.box - spot.edge) - (base.box - base.edge);
    if (bar && block && bar.offsetHeight > 0 && over(from) !== over(to)) {
      const rows = [...bar.parentElement?.children ?? []].filter((node): node is HTMLElement => node !== bar && node instanceof HTMLElement);
      const front = { zIndex: 1, backgroundColor: getComputedStyle(block).backgroundColor };
      motions.push(...carry(rows, over(from), over(to), false), ...rows.map((row) => row.animate([front, front], { duration: left, fill: 'both' })),
        bar.animate([from, to].map((spot) => ({ opacity: 1 + over(spot) / bar.offsetHeight })), { duration: left, easing: CURVE, fill: 'both' }));
    }
    if (under === null) motions.push(...carry(words, from.words - base.words, to.words - base.words, false));
    else if (under > 0) whenStill(view, under, carry(words, 0, under, false));
    const mine = arrive;
    motions[0]?.finished.then(() => { if (arrive === mine) mine(); }, () => undefined);
  };

  const onMove = (event: Event) => {
    const detail = (event as CustomEvent<KeyboardMove>).detail;
    const root = shell();
    cancelAnimationFrame(waiting);
    // The keyboard was already on its way for another field when the app heard so: the app resizes the page for that one,
    // and says nothing when it goes, so no height may stay written here.
    if (other) { release(0, 0); post('still'); return; }
    // The page is as high as the space over the keyboard until the app's new height for it is here, a frame later, and
    // the home indicator's inset with it: it waits for that.
    if (root) root.style.height = `${root.offsetHeight}px`;
    const begin = (frames: number) => {
      if (frames > 0 && window.innerHeight < detail.full - 1) waiting = requestAnimationFrame(() => begin(frames - 1));
      else move(detail);
    };
    begin(4);
  };
  // The message box is the usual field, so the app takes it for granted: its word on a focus can come after the keyboard
  // has begun to move. Another field says so as the finger lands on it.
  const onField = (event: Event) => {
    const field = event.target instanceof Element ? event.target.closest(FIELDS) : null;
    if (!field || other === !field.matches(FIELD)) return;
    other = !other;
    setKeyboardLed(!other);
    if (other) release(0, 0);
    post(other ? 'follow' : 'lead');
  };
  ledAgain = () => { if (!other) return; other = false; setKeyboardLed(true); };
  const onFinger = (event: TouchEvent) => { finger = event.touches.length > 0 && !!inChat(event.target); };
  setKeyboardLed(true);
  post('lead');
  document.documentElement.setAttribute('data-keyboard-led', '');
  document.body.append(ruler);
  window.addEventListener('fire:typing', onMove);
  for (const name of ['touchstart', 'focusin']) document.addEventListener(name, onField, { passive: true });
  for (const name of ['touchstart', 'touchend', 'touchcancel'] as const) document.addEventListener(name, onFinger, { passive: true });
  return () => {
    ledAgain = null;
    settle?.();
    stop();
    release(0, 0);
    ruler.remove();
    setKeyboardLed(false);
    document.documentElement.removeAttribute('data-keyboard-led');
    window.removeEventListener('fire:typing', onMove);
    for (const name of ['touchstart', 'focusin']) document.removeEventListener(name, onField);
    for (const name of ['touchstart', 'touchend', 'touchcancel'] as const) document.removeEventListener(name, onFinger);
  };
}

/** A finger down the chat, or a tap on it, lets the keyboard go. Returns the way out. */
function letGo(): () => void {
  let start: { x: number; y: number; at: number } | null = null;
  const selected = () => !(window.getSelection()?.isCollapsed ?? true);
  const down = (event: TouchEvent) => {
    const finger = event.touches[0];
    start = event.touches.length === 1 && finger && typingNow() && inChat(event.target) && !selected()
      ? { x: finger.clientX, y: finger.clientY, at: event.timeStamp } : null;
  };
  const along = (event: TouchEvent) => {
    const finger = event.touches[0];
    if (!start || !finger) return;
    const dx = finger.clientX - start.x;
    const dy = finger.clientY - start.y;
    if (dy < DRAG || dy < Math.abs(dx) || selected()) return;
    start = null;
    dragged = true;
    stopTyping();
  };
  const up = (event: TouchEvent) => {
    const finger = event.changedTouches[0];
    const from = start;
    start = null;
    if (!from || !finger || event.timeStamp - from.at > TAP_MS) return;
    if (Math.hypot(finger.clientX - from.x, finger.clientY - from.y) > TAP || selected()) return;
    if (event.target instanceof Element && event.target.closest(OWN_TAP)) return;
    event.preventDefault(); // the tap was for this, not for what moves under the finger
    stopTyping();
  };
  const off = () => { start = null; };
  document.addEventListener('touchstart', down, { passive: true });
  document.addEventListener('touchmove', along, { passive: true });
  document.addEventListener('touchend', up, { passive: false });
  document.addEventListener('touchcancel', off, { passive: true });
  return () => {
    document.removeEventListener('touchstart', down);
    document.removeEventListener('touchmove', along);
    document.removeEventListener('touchend', up);
    document.removeEventListener('touchcancel', off);
  };
}

export function useTypingMotion(phone: boolean): void {
  useLayoutEffect(() => {
    if (!phone || typeof document === 'undefined' || !document.addEventListener) return;
    const ways = [letGo(), ...(handler() ? [followApp()] : [])];
    return () => ways.forEach((out) => out());
  }, [phone]);
}
