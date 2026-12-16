// Reduced motion: the system's own setting, or the app's Reduce visual effects (an attribute on html). Code that moves
// things itself (a canvas, a scroll, a timer) asks this instead of the media query alone, so both stop it; CSS motion
// stops through the root rule under the same attribute.
export const REDUCED_EFFECTS_ATTRIBUTE = 'data-fire-reduced-effects';

type Listener = (event: Event) => void;

/** A stand-in for matchMedia('(prefers-reduced-motion: reduce)'): `matches` and its `change` event see both. */
export function reducedMotionQuery() {
  const system = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null;
  const root = typeof document !== 'undefined' ? document.documentElement : null;
  const listeners = new Set<Listener>();
  let observer: MutationObserver | null = null;
  const tell = (event: Event) => { listeners.forEach(listener => listener(event)); };
  const onAttribute = () => tell(new Event('change'));
  return {
    get matches() { return system?.matches === true || root?.hasAttribute(REDUCED_EFFECTS_ATTRIBUTE) === true; },
    addEventListener(_type: 'change', listener: Listener) {
      if (!listeners.size) {
        system?.addEventListener('change', tell);
        if (root && typeof MutationObserver !== 'undefined') {
          observer = new MutationObserver(onAttribute);
          observer.observe(root, { attributes: true, attributeFilter: [REDUCED_EFFECTS_ATTRIBUTE] });
        }
      }
      listeners.add(listener);
    },
    removeEventListener(_type: 'change', listener: Listener) {
      listeners.delete(listener);
      if (listeners.size) return;
      system?.removeEventListener('change', tell);
      observer?.disconnect();
      observer = null;
    },
  };
}

export function motionReduced(): boolean {
  return reducedMotionQuery().matches;
}
