// Match Claude Code to the terminal theme, as Orca 1.4.309's desktop does (claude-code-theme-sync-schedule.ts): a pass
// once the page starts, after any change to the setting, the terminal's look or the window's theme (a 250 ms pause
// first), and again on focus once a minute has passed while on (or while a restore is owed). The colours are Orca's
// claudeCodeThemeFromTerminal over Fire's terminal palette; the engine writes Claude Code's files
// (engine/fire_engine/claude_theme_sync.py), on Fire's window door only.
import { claudeCodeThemeSyncTarget } from '@elmo/orca-terminal/generated/terminal';
import { readTerminalAppearance, terminalDisplaySlot, watchTerminalAppearance } from './terminal-appearance';
import { loadTerminalPreferences, watchTerminalPreferences } from './terminal-preferences';
import { terminalColors } from './terminal-palette';

const SYNC_DEBOUNCE_MS = 250;
const FOCUS_RESYNC_MS = 60_000;

/** The terminal palette as a terminal pane paints it (its tokens are scoped to the pane), without the pane's opacity. */
function currentPalette() {
  const probe = document.createElement('div');
  probe.className = 'fm-terminal-pane';
  probe.hidden = true;
  document.body.append(probe);
  try {
    return terminalColors(getComputedStyle(probe), readTerminalAppearance(), terminalDisplaySlot(document.documentElement));
  } finally {
    probe.remove();
  }
}

/** Starts the sync; returns its stop. */
export function startClaudeCodeThemeSync(platform: string): () => void {
  let enabled = loadTerminalPreferences(platform).claudeCodeThemeSync;
  let lastSynced: string | null = null;
  let lastForcedAt = Date.now();
  let restorePending = false;
  let timer = 0;
  let stopped = false;
  const sync = (force = false) => {
    timer = 0;
    if (stopped) return;
    const target = claudeCodeThemeSyncTarget(enabled, currentPalette());
    const key = JSON.stringify(target);
    if (!target || (key === lastSynced && !force)) return;
    lastSynced = key;
    void fetch('/api/claude-theme', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ target, force }),
    }).then(response => (response.ok ? response.json() : null)).then((answer: { restorePending?: boolean } | null) => {
      restorePending = answer?.restorePending === true;
    }, () => {});
  };
  const schedule = () => {
    window.clearTimeout(timer);
    timer = window.setTimeout(sync, SYNC_DEBOUNCE_MS);
  };
  const unwatchPrefs = watchTerminalPreferences(platform, prefs => {
    if (prefs.claudeCodeThemeSync === enabled) return;
    enabled = prefs.claudeCodeThemeSync;
    schedule();
  });
  const unwatchLook = watchTerminalAppearance(schedule);
  const themeAttributes = new MutationObserver(schedule);
  themeAttributes.observe(document.documentElement, {
    attributes: true, attributeFilter: ['data-constellation-theme', 'data-constellation-mode', 'style', 'class'],
  });
  const scheme = matchMedia('(prefers-color-scheme: dark)');
  scheme.addEventListener('change', schedule);
  const focused = () => {
    if ((enabled || restorePending) && Date.now() - lastForcedAt > FOCUS_RESYNC_MS) {
      lastForcedAt = Date.now();
      sync(true);
    }
  };
  window.addEventListener('focus', focused);
  sync();
  return () => {
    stopped = true;
    window.clearTimeout(timer);
    unwatchPrefs();
    unwatchLook();
    themeAttributes.disconnect();
    scheme.removeEventListener('change', schedule);
    window.removeEventListener('focus', focused);
  };
}
