// fire: a space that scrolls by itself, shared by the theme list and setup's areas. Nothing around it moves, also at its
// ends, and an end fades while there is more past it, so a row there is visibly cut.
'use client';

import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import './scroll-area.css';

/** Whether a scroller has more above and below, from a mark at each end of what it holds. */
export function useScrollEnds(): {
  scroller: RefObject<HTMLDivElement>; top: RefObject<HTMLSpanElement>; bottom: RefObject<HTMLSpanElement>;
  more: Readonly<{ above: boolean; below: boolean }>;
} {
  const scroller = useRef<HTMLDivElement>(null);
  const top = useRef<HTMLSpanElement>(null);
  const bottom = useRef<HTMLSpanElement>(null);
  const [more, setMore] = useState({ above: false, below: false });
  useEffect(() => {
    if (!scroller.current || !top.current || !bottom.current || typeof IntersectionObserver === 'undefined') return;
    const watch = new IntersectionObserver((seen) => setMore((was) => seen.reduce((next, entry) => (
      entry.target === top.current ? { ...next, above: !entry.isIntersecting } : { ...next, below: !entry.isIntersecting }), was)), { root: scroller.current });
    watch.observe(top.current);
    watch.observe(bottom.current);
    return () => watch.disconnect();
  }, []);
  return { scroller, top, bottom, more };
}

export function ScrollArea({ className, children }: { className?: string; children: ReactNode }) {
  const { scroller, top, bottom, more } = useScrollEnds();
  return <div ref={scroller} className={className ? `fm-scroll ${className}` : 'fm-scroll'} data-more-above={more.above || undefined} data-more-below={more.below || undefined}>
    <div className="fm-scroll-in">
      <span ref={top} className="fm-scroll-end" data-end="top" aria-hidden="true" />
      {children}
      <span ref={bottom} className="fm-scroll-end" data-end="bottom" aria-hidden="true" />
    </div>
  </div>;
}
