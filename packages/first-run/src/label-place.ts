// fire: where the downloads label stands. Its place is the window's top right, in front of the chat. Where something to
// press lies there (a strip's icons, a panel's or a window's buttons, a file's page), it stands at the nearest spot with
// nothing to press under it. One rule for every screen: it asks what is under it, never which screen it is on.
import { useLayoutEffect, type RefObject } from 'react';

export type Box = { left: number; top: number; right: number; bottom: number };

const PRESSABLE = `a[href], button, input, textarea, select, summary, [contenteditable='true'],
  ${['button', 'link', 'tab', 'switch', 'checkbox', 'radio', 'menuitem', 'option', 'slider'].map((role) => `[role='${role}']`).join(', ')}`;
/** The chat the label stands in front of. */
const CHAT = '.fm-transcript-viewport';
/** A file's page is pressable all over: its text is there to select and edit. */
const PAGE = '.fm-file-body';
/** A window's edges, to size it by: each is as long as the window, so the label never takes one away. */
const EDGE = '.se-interactive-surface__resize';
/** In px: from the window's edges and from what it steps aside for; and between two looks under it (no button is smaller). */
const GAP = 4;
const STEP = 8;
const PAUSE_MS = 150;

const meets = (a: Box, b: Box) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;

/** The spot nearest to `home`, inside `room`, that no box `under` it takes; `home` where there is none. */
export function nearestClear(home: Box, room: Box, under: (place: Box) => Box | null): Box {
  const width = home.right - home.left;
  const height = home.bottom - home.top;
  const far = (box: Box) => Math.hypot(box.left - home.left, box.top - home.top);
  const waiting = [home];
  const seen = new Set<string>();
  // A window has tens of buttons near its corner, not hundreds: past that the label stays where it was.
  for (let tries = 0; waiting.length && tries < 200; tries += 1) {
    waiting.sort((a, b) => far(a) - far(b));
    const place = waiting.shift()!;
    const taken = under(place);
    if (!taken) return place;
    for (const [left, top] of [[taken.left - GAP - width, place.top], [place.left, taken.bottom + GAP], [place.left, taken.top - GAP - height]] as const) {
      const next = { left, top, right: left + width, bottom: top + height };
      const key = `${left},${top}`;
      if (seen.has(key) || left < room.left || top < room.top || next.right > room.right || next.bottom > room.bottom) continue;
      seen.add(key);
      waiting.push(next);
    }
  }
  return home;
}

/** What takes a place: the first thing to press under it, or, in a part that scrolls, the whole way such a thing goes. */
function pressableUnder(label: Element) {
  const spans = new Map<Element, Box[]>();
  const spansOf = (scroller: Element) => {
    let found = spans.get(scroller);
    if (!found) {
      const frame = scroller.getBoundingClientRect();
      found = [...scroller.querySelectorAll(PRESSABLE)].map((node) => node.getBoundingClientRect()).filter((box) => box.width && box.height)
        .map(({ left, right }) => ({ left, right, top: frame.top, bottom: frame.bottom }));
      spans.set(scroller, found);
    }
    return found;
  };
  return (place: Box): Box | null => {
    for (let y = place.top + 1; ; y = Math.min(y + STEP, place.bottom - 1)) {
      for (let x = place.right - 1; ; x = Math.max(x - STEP, place.left + 1)) {
        const at = document.elementsFromPoint(x, y).find((node) => !label.contains(node) && !node.matches(EDGE));
        if (at && !at.closest(CHAT)) {
          const pressed = at.closest(PAGE) ?? at.closest(PRESSABLE);
          const scroller = scrollerOf(at);
          const taken = scroller ? spansOf(scroller).find((box) => meets(box, place)) : undefined;
          if (taken) return taken;
          if (pressed && !pressed.contains(label)) return pressed.getBoundingClientRect();
        }
        if (x <= place.left + 1) break;
      }
      if (y >= place.bottom - 1) return null;
    }
  };
}

function scrollerOf(node: Element): Element | null {
  for (let at: Element | null = node; at; at = at.parentElement) {
    if (at.scrollHeight > at.clientHeight && /auto|scroll/.test(getComputedStyle(at).overflowY)) return at;
  }
  return null;
}

/** Keeps the label in its clear place, looked for again after what is around it changed. Not `free`, it stays where it is:
 *  while its list is open (under the pointer), and in setup's title bar. */
export function useClearPlace(label: RefObject<HTMLElement | null>, free: boolean): void {
  useLayoutEffect(() => {
    const node = label.current;
    if (!node || !free || typeof document.elementsFromPoint !== 'function') return;
    const look = () => {
      node.style.removeProperty('--label-top');
      node.style.removeProperty('--label-end');
      const home = node.getBoundingClientRect();
      const { clientWidth, clientHeight } = document.documentElement;
      const place = nearestClear(home, { left: GAP, top: GAP, right: clientWidth - GAP, bottom: clientHeight / 2 }, pressableUnder(node));
      if (place === home) return;
      node.style.setProperty('--label-top', `${place.top}px`);
      node.style.setProperty('--label-end', `${clientWidth - place.right}px`);
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const soon = () => { timer ??= setTimeout(() => { timer = undefined; look(); }, PAUSE_MS); };
    look();
    const around = new MutationObserver((changes) => {
      if (changes.some(({ target }) => !node.contains(target) && !(target instanceof Element && target.closest(CHAT)))) soon();
    });
    around.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'style', 'hidden', 'open'] });
    const size = new ResizeObserver(soon); // its words changed
    size.observe(node);
    window.addEventListener('resize', soon);
    document.addEventListener('transitionend', soon);
    document.addEventListener('animationend', soon);
    return () => {
      clearTimeout(timer);
      around.disconnect();
      size.disconnect();
      window.removeEventListener('resize', soon);
      document.removeEventListener('transitionend', soon);
      document.removeEventListener('animationend', soon);
    };
  }, [label, free]);
}
