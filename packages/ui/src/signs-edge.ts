import { useLayoutEffect, type RefObject } from 'react';

// Where a menu ends at the window's right edge: before the clock, camera and battery of a folding phone, when it opens as
// high as they stand. The page's marks say where that is (html[data-side-strip], html[data-top-signs]: phone.ts, from the
// app's word); without one, as on every other device, it is the window's own edge.

/** The room a menu at `top` has from the window's left edge. */
export function menuEnd(top: number): number {
  const root = document.documentElement;
  if (!root?.matches?.('[data-side-strip="right"], [data-top-signs]')) return window.innerWidth;
  const said = (name: string) => parseFloat(root.style.getPropertyValue(name)) || 0;
  return top < said('--fm-signs-high') ? window.innerWidth - said('--fm-signs-wide') : window.innerWidth;
}

/** Keeps a bar's buttons clear of those signs and of the screen's curve (--fm-curve), wherever its window stands: it says
 *  on the bar how much of its ends lies under them (--fm-bar-clear-left, --fm-bar-clear-right; the bar pads by it). Nothing on any other device. */
export function useClearOfSigns(bar: RefObject<HTMLElement | null>): void {
  useLayoutEffect(() => {
    const node = bar.current;
    if (!node || typeof ResizeObserver !== 'function') return;
    const root = document.documentElement;
    const look = () => {
      const side = root.hasAttribute('data-top-signs') ? 'right' : root.getAttribute('data-side-strip');
      const box = node.getBoundingClientRect();
      const said = (name: string) => parseFloat(root.style.getPropertyValue(name)) || 0;
      const wide = side && box.top < said('--fm-signs-high') ? said('--fm-signs-wide') : 0;
      const curve = side && box.top < said('--fm-curve') ? said('--fm-curve') : 0; // in the screen's round corner
      for (const [end, from] of [['left', box.left], ['right', window.innerWidth - box.right]] as const) {
        const name = `--fm-bar-clear-${end}`, much = Math.max(0, (side === end ? Math.max(wide, curve) : curve) - from);
        if (much) node.style.setProperty(name, `${much}px`);
        else if (node.style.getPropertyValue(name)) node.style.removeProperty(name);
      }
    };
    look();
    const sizes = new ResizeObserver(look);
    sizes.observe(node);
    if (node.parentElement) sizes.observe(node.parentElement); // a window that grows moves its bar
    const signs = new MutationObserver(look);
    signs.observe(root, { attributes: true, attributeFilter: ['data-side-strip', 'data-top-signs'] });
    document.addEventListener('animationend', look); // a window that came in with a movement stands now
    window.addEventListener('resize', look);
    return () => {
      sizes.disconnect();
      signs.disconnect();
      document.removeEventListener('animationend', look);
      window.removeEventListener('resize', look);
    };
  }, [bar]);
}
