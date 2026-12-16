import { useLayoutEffect } from 'react';
import settingsManifest from '@/settings/manifest/constellation-settings.manifest.json';
import type { SettingsManifest } from '@/settings/manifest';
import { readTerminalAppearance, terminalDisplaySlot, watchTerminalAppearance } from '@elmo/side-pane/terminal-appearance';
import { terminalColors } from '@elmo/side-pane/terminal-palette';
import type { FireAppearance } from './preferences';
import { applyWindowMaterial, readWindowMaterial } from './window-material';

export const appearanceManifest = settingsManifest as SettingsManifest;

export function useAppLook(prefs: FireAppearance) {
  useLayoutEffect(() => {
    let active = true;
    const receive = (event: Event) => applyWindowMaterial((event as CustomEvent).detail, prefs.reduceEffects);
    window.addEventListener('fire:window.material', receive);
    void readWindowMaterial().then(result => {
      if (active) applyWindowMaterial(result, prefs.reduceEffects);
    });
    return () => { active = false; window.removeEventListener('fire:window.material', receive); };
  }, [prefs.reduceEffects]);

  useLayoutEffect(() => {
    const root = document.documentElement;
    function refresh() {
      const mode = terminalDisplaySlot(root);
      const matchChat = prefs.chatMatchTerminal;
      if (matchChat) {
        // Read the selected base theme before applying the matching overrides.
        root.removeAttribute('data-fire-app-match-terminal');
        const palette = terminalColors(getComputedStyle(root), readTerminalAppearance(), mode);
        root.style.setProperty('--fm-look-background', palette.background ?? '');
        root.style.setProperty('--fm-look-foreground', palette.foreground ?? '');
      } else {
        root.style.removeProperty('--fm-look-background');
        root.style.removeProperty('--fm-look-foreground');
      }
      root.removeAttribute('data-fire-app-match-terminal');
      root.toggleAttribute('data-fire-chat-match-terminal', matchChat);
      if (prefs.iconTheme === 'file-types') root.dataset.fireIconTheme = prefs.iconTheme;
      else delete root.dataset.fireIconTheme;
    }
    const appearance = new MutationObserver(refresh);
    appearance.observe(root, { attributes: true, attributeFilter: ['data-constellation-mode', 'data-constellation-theme'] });
    const unwatch = watchTerminalAppearance(refresh);
    const system = matchMedia('(prefers-color-scheme: dark)');
    system.addEventListener('change', refresh);
    refresh();
    return () => {
      appearance.disconnect();
      unwatch();
      system.removeEventListener('change', refresh);
    };
  }, [prefs.iconTheme, prefs.chatMatchTerminal]);
}
