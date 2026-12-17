// fire: a real keyboard on an iPad, while the app's own message box has it (app-box.ts).
//
// The keys are the app's then, and the page hears none of them. So it names the ones that are Fire's: every shortcut that
// works while the user types, as the user has set it (Settings, Keyboard shortcuts), and whether a list of the composer's is
// open, whose arrows, Tab and Escape are the list's. The app passes those on (`key`), and they run as they always do.
import { useEffect } from 'react';
import { effectiveBindings, shortcutPlatform, shortcuts, subscribeToShortcuts } from '@elmo/ui/shortcuts';
import { toApp } from './app-box';

/** A key in one of these belongs to a place that has the keyboard, which is not the message box. */
const ELSEWHERE = new Set(['terminal', 'comment', 'explorer', 'editor', 'hud']);
const LISTS = '.fm-chat-commands, .fm-file-mentions';
const FIELDS = 'textarea, input, [contenteditable]';
const FIELD = '.se-composer-textarea';
const TAP_MS = 450; // ui-gate-ok: how long a finger rests before it is no tap, not a drawn duration

/** The chords that are Fire's while the user types. Those without ⌘, ⌃ or ⌥ stay the text's. */
export function appChords(platform = shortcutPlatform()): string[] {
  const chords = shortcuts.filter((row) => row.command && !ELSEWHERE.has(row.scope) && !row.when?.includes('notEditing'))
    .flatMap((row) => effectiveBindings(row.id, platform).flatMap((chord) => (
      row.indexed ? Array.from({ length: 9 }, (_, i) => chord.replace(/Digit1$/, `Digit${i + 1}`)) : [chord])));
  return [...new Set(chords)].filter((chord) => /(Meta|Ctrl|Alt)\+/.test(chord));
}

export function useAppKeys(dock: HTMLElement | null, on: boolean): void {
  useEffect(() => {
    if (!on || !dock) return;
    let told = '', chords = appChords();
    const tell = () => {
      const list = !!document.querySelector(LISTS), now = `${list} ${chords.join()}`;
      if (now !== told) { told = now; toApp({ word: 'keys', chords, list }); }
    };
    tell();
    const lists = new MutationObserver(tell);
    lists.observe(document.body, { childList: true });
    lists.observe(dock, { childList: true, subtree: true });
    const out = subscribeToShortcuts(() => { chords = appChords(); tell(); });
    // Another field of the page's takes the keyboard (a search, Settings): the app's lets it go.
    const other = (event: Event) => {
      const field = event.target instanceof Element ? event.target.closest(FIELDS) : null;
      if (field && !field.matches(FIELD)) toApp({ word: 'blur' });
    };
    for (const name of ['touchstart', 'focusin']) document.addEventListener(name, other, { passive: true });
    // A finger on another pane: the keyboard stays up, and goes with the box. One that rests there selects the chat's words.
    let down = 0;
    const pane = (event: TouchEvent) => {
      if (event.type === 'touchstart') {
        const at = event.target instanceof Element ? event.target : null;
        const there = !at?.closest(FIELDS) && at?.closest('[data-tab-group-body-id]')?.closest('[data-tab-group-id]:not([data-focused])');
        down = there ? event.timeStamp : 0;
      }
      if (down && event.timeStamp - down < TAP_MS) toApp({ word: 'stay' });
    };
    for (const name of ['touchstart', 'touchend'] as const) document.addEventListener(name, pane, { passive: true, capture: true });
    return () => {
      for (const name of ['touchstart', 'touchend'] as const) document.removeEventListener(name, pane, { capture: true });
      lists.disconnect();
      out();
      for (const name of ['touchstart', 'focusin']) document.removeEventListener(name, other);
    };
  }, [dock, on]);
}
