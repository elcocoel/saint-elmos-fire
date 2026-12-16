import { useCallback, useEffect, useState, type RefObject } from 'react';
import { hudMessage, shell } from './shell';
import { useViewedInterval } from './viewed-interval';

const THREAD_ALWAYS_BELOW = true;
export function parkedEdge(previous: 'top' | 'bottom', gap: number, alwaysBelow = THREAD_ALWAYS_BELOW) {
  return alwaysBelow || gap <= 0 ? 'top' : gap >= 4 ? 'bottom' : previous;
}

export function useHudEdge() {
  const [edge, setEdge] = useState<'top' | 'bottom'>('top');
  const measure = useCallback(() => {
    const screen = window.screen as Screen & { availTop?: number };
    setEdge(previous => parkedEdge(previous, window.screenY - (screen.availTop ?? 0)));
  }, []);
  useViewedInterval(measure, 300);
  useEffect(() => {
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [measure]);
  return edge;
}

export function useFullscreenApp() {
  const [active, setActive] = useState(false);
  useEffect(() => {
    const update = (event: Event) => setActive((event as CustomEvent).detail?.active === true);
    window.addEventListener('fire:hud-game', update);
    hudMessage('hud.context');
    return () => window.removeEventListener('fire:hud-game', update);
  }, []);
  return active;
}

export function useHudMaterial(rootRef: RefObject<HTMLElement | null>, filled: boolean) {
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const appearance = window.matchMedia('(prefers-color-scheme: dark)');
    let frame: number | undefined;
    let last = '';
    const update = () => {
      const drawer = !!root.querySelector('[data-slot="composer-completion-drawer"], [role=listbox]');
      root.toggleAttribute('data-hud-drawer', drawer);
      const engaged = filled && !drawer && document.hasFocus() && !!root.querySelector('textarea:focus');
      const mode = document.documentElement.dataset.constellationMode;
      const dark = mode === 'dark' || (mode === 'system' && appearance.matches);
      const bar = root.querySelector('.hud-bar');
      const radius = bar ? parseFloat(getComputedStyle(bar).borderTopLeftRadius) : 0;
      if (last === [engaged, dark, radius].join()) return;
      last = [engaged, dark, radius].join();
      hudMessage('hud.frost', {engaged, dark, radius});
    };
    const schedule = () => {
      if (frame === undefined) frame = requestAnimationFrame(() => { frame = undefined; update(); });
    };
    const observer = new MutationObserver(schedule);
    observer.observe(root, {childList: true, subtree: true});
    observer.observe(document.documentElement, {attributes: true, attributeFilter: ['data-constellation-mode', 'data-constellation-theme']});
    appearance.addEventListener('change', schedule);
    root.addEventListener('focusin', update);
    root.addEventListener('focusout', schedule);
    window.addEventListener('focus', schedule);
    window.addEventListener('blur', schedule);
    update();
    return () => {
      observer.disconnect();
      appearance.removeEventListener('change', schedule);
      if (frame !== undefined) cancelAnimationFrame(frame);
      root.removeEventListener('focusin', update);
      root.removeEventListener('focusout', schedule);
      window.removeEventListener('focus', schedule);
      window.removeEventListener('blur', schedule);
      if (shell()) hudMessage('hud.frost', {engaged: false, dark: false});
    };
  }, [rootRef, filled]);
}
