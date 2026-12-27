// fire (new): hears a thing move in the window, when nothing else says so.
//
// What opens beside a button (a popover, a menu) is placed from the button's box, and placed again when the window is
// resized or a list scrolls. A button can move with neither: the chat it stands in is carried by a transform while a
// phone's keyboard comes or goes (side-pane's typing-motion.ts), or words streaming in above push it down. The menu of a
// queued message stood where its button had been, a hand's width above the card, once the keyboard had left.
//
// An IntersectionObserver whose root box is cut down to the thing's own box hears it leave that box, by one pixel or by
// a screen. Nothing runs while it stays where it is. (The way @floating-ui/dom's autoUpdate hears a layout shift.)
//
//   const stop = watchPlace(button, () => measureAgain());

type Box = { left: number; top: number; width: number; height: number };
type Watched = { getBoundingClientRect(): Box };
type View = { innerWidth: number; innerHeight: number };

/** The root margins that cut the window down to `box`: top, right, bottom, left, whole pixels. */
export function marginsAround(box: Box, view: View): string {
  const cut = (px: number) => `${-Math.floor(px)}px`;
  return [box.top, view.innerWidth - (box.left + box.width), view.innerHeight - (box.top + box.height), box.left].map(cut).join(' ');
}

/** Calls `moved` each time `thing` is somewhere else in the window than it was. Returns the way out. */
export function watchPlace(thing: Element, moved: () => void, view: View = window): () => void {
  if (typeof IntersectionObserver !== 'function') return () => {};
  let observer: IntersectionObserver | null = null;
  let again: ReturnType<typeof setTimeout> | undefined;
  const stop = () => {
    observer?.disconnect();
    observer = null;
    clearTimeout(again);
  };
  // `whole`: how much of the thing shows in the window where it stands (1, or less at the window's edge).
  const watch = (whole = 1) => {
    stop();
    const box = (thing as unknown as Watched).getBoundingClientRect();
    if (!box.width || !box.height) return;
    let first = true;
    observer = new IntersectionObserver((entries) => {
      const entry = entries[entries.length - 1];
      const shows = entry?.intersectionRatio ?? 0;
      // Under load the first answer can come after it has already gone, and still say "whole": its box says where it is.
      const at = entry?.boundingClientRect;
      if (first && at && (Math.floor(at.left) !== Math.floor(box.left) || Math.floor(at.top) !== Math.floor(box.top))) { moved(); watch(); return; }
      if (shows !== whole) {
        // The first answer says how much of it shows here; a later one, that it has left this box.
        if (!first) { moved(); watch(); return; }
        // Out of the window altogether there is no box to leave: look again in a while.
        if (!shows) again = setTimeout(() => { moved(); watch(); }, 1000); // ui-gate-ok: a wait, not a drawn duration
        else watch(shows);
      }
      first = false;
    }, { rootMargin: marginsAround(box, view), threshold: Math.max(0, Math.min(1, whole)) || 1 });
    observer.observe(thing);
  };
  watch();
  return stop;
}
