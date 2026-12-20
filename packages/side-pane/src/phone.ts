// fire: the one switch that says "this is a phone".
// A touch screen that can't hover, on a phone-sized screen (either orientation) or in a narrow window. Fire for iPhone's
// web view and Safari on an iPhone match it; a Mac's window, however narrow, never does (it hovers, with a fine pointer),
// so the desktop stays exactly as it is. The shell (CompanionShell) reads it once and marks the page `html[data-phone]`;
// every phone-only rule, in any package, keys on that mark and nothing else.
//
// Height is read from the screen, never from the window: the on-screen keyboard shortens the page (the iOS app keeps
// the keyboard's region, and the page asks for interactive-widget=resizes-content), so a maximised iPad with the full
// keyboard up is 633 points tall, a phone's height. Its screen's short side stays 1024. The keyboard never narrows the
// window, so the width half reads the window: an iPad in a narrow window still gets the phone's layout.
import { useLayoutEffect, useState } from 'react';

import { TOUCH_QUERY } from '@elmo/ui/client-platform';

/** A touch screen that can't hover: an iPhone or an iPad, never a Mac. */
export { TOUCH_QUERY } from '@elmo/ui/client-platform';
/** A window as narrow as a phone. */
export const NARROW_QUERY = '(max-width: 40rem)'; // ui-gate-ok: a media query cannot read a token
/** The same edge in CSS pixels, for the screen's short side (a media query's rem is the initial 16px). */
export const PHONE_EDGE = 640; // ui-gate-ok: a screen measure in CSS pixels, the 40rem above

export interface PhoneFacts {
  touch: boolean;
  narrow: boolean;
  /** The screen's short side in CSS pixels, or null where there is no screen to read. */
  screenShort: number | null;
}

/** Whether these facts make a phone. The window's height is not one of them: the keyboard changes it. */
export const isPhone = ({ touch, narrow, screenShort }: PhoneFacts): boolean =>
  touch && (narrow || (screenShort != null && screenShort > 0 && screenShort <= PHONE_EDGE));

function facts(): PhoneFacts | null {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return null;
  const screen = (window as { screen?: { width?: number; height?: number } }).screen;
  const short = screen && screen.width && screen.height ? Math.min(screen.width, screen.height) : null;
  return { touch: window.matchMedia(TOUCH_QUERY).matches, narrow: window.matchMedia(NARROW_QUERY).matches, screenShort: short };
}

const matches = () => { const now = facts(); return now != null && isPhone(now); };
const matchesWidth = () => { const now = facts(); return now != null && isPhone(now) && now.narrow; };

/** Reads one of the two above, and again when the window or its pointer changes. */
function useFacts(read: () => boolean): boolean {
  const [value, setValue] = useState(read);
  useLayoutEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const lists = [window.matchMedia(TOUCH_QUERY), window.matchMedia(NARROW_QUERY)];
    const update = () => setValue(read());
    update();
    for (const list of lists) list.addEventListener('change', update);
    return () => { for (const list of lists) list.removeEventListener('change', update); };
  }, [read]);
  return value;
}

/** Whether the page is on a phone held upright (or in as narrow a window): one column, in CSS
 *  `@media (max-width: 40rem)` with `:root[data-phone]`. A phone on its side has room for two. */
export const usePhoneWidth = (): boolean => useFacts(matchesWidth);

/** Whether the page is on a phone; marks `html[data-phone]` before the first paint and follows the window (a rotation leaves the screen's short side as it is). */
export function usePhone(): boolean {
  const phone = useFacts(matches);
  useLayoutEffect(() => {
    const root = typeof document === 'undefined' ? null : document.documentElement;
    if (!root || typeof root.setAttribute !== 'function') return; // a renderer test's stand-in document
    if (phone) root.setAttribute('data-phone', '');
    else root.removeAttribute('data-phone');
  }, [phone]);
  return phone;
}
