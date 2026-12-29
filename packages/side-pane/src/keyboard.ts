// fire: whether the on-screen keyboard is up, marked `html[data-keyboard]` for the rules that make room for it.
// No browser reports the keyboard; the page sees what it does: a text field has focus on a touch screen and the page
// lost a keyboard's height (the iOS app's web view shrinks; Safari shrinks the visual viewport). A hardware keyboard
// leaves only its shortcut bar, well under a keyboard's height, so it marks nothing, and a Mac, which hovers, never
// marks. The keyboard never narrows the page: a change of width (a rotation, a window resized) keeps the mark as it was
// until the field lets go.
// A field that lets go leaves the keyboard on the screen for a moment more, and the page as short. The mark stays until
// the page has its height back: a finger's tap on a button takes the cursor from the field with its press, and what
// came back under the finger before its click (the phone's usage line) got the click instead of the button.
import { useLayoutEffect, useState } from 'react';

import { TOUCH_QUERY } from './phone';

/** Less than this lost is a shortcut bar or a window's own resize, not the keyboard. */
export const KEYBOARD_MIN = 150; // ui-gate-ok: a measure of the page in CSS pixels, not a drawn size
/** The longest a keyboard that lost its field takes to leave; after it the mark goes, whatever the page's height says. */
export const LEAVING_MS = 700; // ui-gate-ok: a wait for iOS's keyboard, nothing drawn

export interface KeyboardWatch {
  /** The page's height before the field took focus (at this width), the tallest since. */
  tall: number;
  width: number;
  up: boolean;
}

export interface PageNow {
  touch: boolean;
  typing: boolean;
  /** A field let go a moment ago (within LEAVING_MS): its keyboard may still be on the screen. */
  leaving?: boolean;
  width: number;
  height: number;
}

/** The next state of the watch, from what the page is now. */
export function watchKeyboard(last: KeyboardWatch | null, now: PageNow): KeyboardWatch {
  // On its way out: no field any more, the page still short by a keyboard, at the same width.
  if (now.touch && !now.typing && now.leaving && last?.up && last.width === now.width && last.tall - now.height >= KEYBOARD_MIN) return last;
  if (!now.touch || !now.typing || last == null) return { tall: now.height, width: now.width, up: false };
  if (last.width !== now.width) return { tall: last.up ? now.height + KEYBOARD_MIN : now.height, width: now.width, up: last.up };
  const tall = Math.max(last.tall, now.height);
  return { tall, width: now.width, up: tall - now.height >= KEYBOARD_MIN };
}

/** The app's own message box has the keyboard (@elmo/composer-voice/native-box): no field of the page has the focus then. */
let appField = false;
/** The iPad's app says itself whether the on-screen keyboard is up for it: the page can't tell that from a turned iPad. */
let appKeyboard: boolean | undefined;
let look: (() => void) | null = null;
let letsGo: (() => void) | null = null;
export function setAppField(on: boolean, up?: boolean): void {
  if (on === appField && up === appKeyboard) return;
  const gone = appField && !on;
  appField = on;
  appKeyboard = on ? up : undefined;
  if (gone) letsGo?.(); // as a field of the page's own lets go: its keyboard is still on the screen
  else look?.();
}

const typing = (node: Element | null): boolean =>
  !!node && (node.tagName === 'TEXTAREA' || (node as HTMLElement).isContentEditable
    || (node.tagName === 'INPUT' && !/^(button|checkbox|color|file|hidden|image|radio|range|reset|submit)$/i.test((node as HTMLInputElement).type)));

function pageNow(): PageNow {
  const view = window.visualViewport;
  return {
    touch: window.matchMedia(TOUCH_QUERY).matches,
    typing: appField || typing(document.activeElement),
    width: window.innerWidth,
    height: Math.min(window.innerHeight, view ? view.height : window.innerHeight),
  };
}

/** Marks the page for a keyboard that is up, or not. */
export function markKeyboard(up: boolean): void {
  const root = typeof document === 'undefined' ? null : document.documentElement;
  if (!root || typeof root.setAttribute !== 'function') return; // a renderer test's stand-in document
  if (up) root.setAttribute('data-keyboard', '');
  else root.removeAttribute('data-keyboard');
}

/** The keyboard takes its room after the field got the focus, so a field low in a list or a window is under it by then,
 *  and iOS brings it back only at the first letter. A field that shows whole stays where it is; a tall one is left to
 *  iOS, which knows the line the cursor is on. The window's own height (100dvh) follows the page's a frame or two behind,
 *  and only then has the list its new height; where the window keeps its height (Safari) the browser moves the page. */
function showField(frames = 60): void {
  const field = document.activeElement;
  if (!field || !typing(field) || field.getBoundingClientRect().height > window.innerHeight / 2) return;
  const shell = document.querySelector<HTMLElement>('.fm-shell');
  if (shell && shell.offsetHeight > pageNow().height + 1) {
    if (frames > 0) requestAnimationFrame(() => showField(frames - 1));
    return;
  }
  (field.closest('.fm-row') ?? field).scrollIntoView?.({ block: 'nearest' });
}

let led = false;
/** While Fire for iPhone's keyboard is up for the message box, the page's own movement sets the mark (typing-motion.ts). */
export function setKeyboardLed(on: boolean): void { led = on; }

/** Whether the on-screen keyboard is up; marks `html[data-keyboard]` while it is. */
export function useKeyboard(): boolean {
  const [up, setUp] = useState(false);
  useLayoutEffect(() => {
    if (typeof window.matchMedia !== 'function' || typeof document === 'undefined' || !document.addEventListener) return;
    let watch: KeyboardWatch | null = null;
    let left = -LEAVING_MS;
    let shown = Infinity; // the page's height at the last look
    let leaving: ReturnType<typeof setTimeout> | undefined;
    const update = () => {
      if (led) return;
      const before = watch?.up ? shown : Infinity;
      const now = pageNow();
      shown = now.height;
      watch = watchKeyboard(watch, { ...now, leaving: performance.now() - left < LEAVING_MS });
      if (appKeyboard !== undefined) watch = { ...watch, up: appKeyboard };
      markKeyboard(watch.up);
      setUp(watch.up);
      if (watch.up && !appField && shown < before) requestAnimationFrame(() => showField()); // once what makes room for it has
    };
    // Focus moving from one field to the next passes through the page: read it once the next field has it.
    // The keyboard it leaves is gone when the page has its height back ("resize"), or after LEAVING_MS at the latest.
    const away = () => {
      left = performance.now();
      setTimeout(update, 0);
      clearTimeout(leaving);
      leaving = setTimeout(update, LEAVING_MS);
    };
    update();
    look = update;
    letsGo = away;
    const view = window.visualViewport;
    window.addEventListener('resize', update);
    view?.addEventListener('resize', update);
    document.addEventListener('focusin', update);
    document.addEventListener('focusout', away);
    return () => {
      look = null;
      letsGo = null;
      clearTimeout(leaving);
      window.removeEventListener('resize', update);
      view?.removeEventListener('resize', update);
      document.removeEventListener('focusin', update);
      document.removeEventListener('focusout', away);
    };
  }, []);
  useLayoutEffect(() => () => markKeyboard(false), []);
  return up;
}
