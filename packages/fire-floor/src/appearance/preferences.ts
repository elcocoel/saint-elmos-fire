// Local renderer preferences, adapted from stablyai/orca @ ccd4592, src/shared/{left-sidebar-appearance,
// native-chat/native-chat-appearance-settings}. MIT, Copyright (c) 2026 Lovecast Inc.
// Omitted sizes leave Fire's theme typography in charge. Width uses the existing chat-settings store.
export const STORAGE_KEY = 'fire.appearance';
export const SAME_AS_IDE = 'Same as IDE font';
export const CHAT_DEFAULTS = { turnDiffs: true, chatFont: '', textSize: null as number | null, codeSize: null as number | null, contrast: 100, chatMatchTerminal: false };
export const DEFAULTS = {
  ideFont: '', reduceEffects: false, tinted: false, tint: '#18181b', strength: 8,
  lightAppTheme: '', darkAppTheme: '', iconTheme: 'built-in' as 'built-in' | 'file-types',
  statusBar: true, settingsKey: false, ...CHAT_DEFAULTS,
};
export type FireAppearance = typeof DEFAULTS;

function numberIn(value: unknown, min: number, max: number, fallback: number | null) {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.max(min, Math.min(max, Math.round(value))) : fallback;
}

function font(value: unknown): string {
  return typeof value === 'string' && /^[\p{L}\p{N} ._-]{1,100}$/u.test(value) ? value.trim() : '';
}

export function normalizeAppearance(raw: unknown): FireAppearance {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return DEFAULTS;
  const v = raw as Record<string, unknown>;
  return {
    ideFont: font(v.ideFont), chatFont: font(v.chatFont), reduceEffects: v.reduceEffects === true,
    statusBar: v.statusBar !== false, settingsKey: v.settingsKey === true, turnDiffs: v.turnDiffs !== false, tinted: v.tinted === true,
    tint: typeof v.tint === 'string' && /^#[a-f0-9]{6}$/i.test(v.tint) ? v.tint : DEFAULTS.tint,
    strength: numberIn(v.strength, 0, 35, DEFAULTS.strength)!,
    textSize: numberIn(v.textSize, 12, 20, null), codeSize: numberIn(v.codeSize, 10, 18, null),
    contrast: numberIn(v.contrast, 50, 150, 100)!,
    lightAppTheme: typeof v.lightAppTheme === 'string' ? v.lightAppTheme.slice(0, 160) : '',
    darkAppTheme: typeof v.darkAppTheme === 'string' ? v.darkAppTheme.slice(0, 160) : '',
    iconTheme: v.iconTheme === 'file-types' ? 'file-types' : 'built-in',
    chatMatchTerminal: v.chatMatchTerminal === true,
  };
}

export function readPreferences(fallback = DEFAULTS): FireAppearance {
  try { return normalizeAppearance(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null')); }
  catch { return fallback; }
}


/** Variables on html reach the shell, the transcript in every pane, and portalled windows. */
export function applyPreferences(root: HTMLElement, value: FireAppearance) {
  const chatFont = value.chatFont === SAME_AS_IDE ? 'var(--font-sans)'
    : value.chatFont || value.ideFont ? `"${value.chatFont || value.ideFont}", var(--font-sans)` : '';
  // Increase the distance of each theme ink channel from mid-grey, keeping light and dark themes in their own hue.
  const stronger = ['r', 'g', 'b'].map(channel => `calc((${channel} - 127.5) * ${value.contrast / 100} + 127.5)`).join(' ');
  const vars = {
    '--fm-ide-font': value.ideFont && `"${value.ideFont}", system-ui, sans-serif`,
    '--fm-chat-font': chatFont,
    '--fm-chat-text-size': value.textSize && `${value.textSize}px`,
    '--fm-chat-code-size': value.codeSize && `${value.codeSize}px`,
    '--fm-sidebar-tint': value.tinted && `color-mix(in srgb, ${value.tint} ${value.strength}%, var(--surface-card))`,
    '--fm-chat-ink': value.contrast !== 100 && (value.contrast < 100
      ? `color-mix(in srgb, var(--text-primary) ${value.contrast}%, var(--background))`
      : `rgb(from var(--text-primary) ${stronger})`),
  };
  for (const [key, val] of Object.entries(vars)) {
    if (val) root.style.setProperty(key, val);
    else root.style.removeProperty(key);
  }
  root.toggleAttribute('data-fire-ide-font', !!value.ideFont);
  root.toggleAttribute('data-fire-reduced-effects', value.reduceEffects);
  root.toggleAttribute('data-fire-hide-status', !value.statusBar);
  // Unified (reading code is Fire's): the changed-files card under a reply, for every connected app.
  root.toggleAttribute('data-fire-hide-turn-diffs', !value.turnDiffs);
  root.toggleAttribute('data-fire-chat-font', !!chatFont);
  root.toggleAttribute('data-fire-chat-size', value.textSize !== null);
  root.toggleAttribute('data-fire-code-size', value.codeSize !== null);
  root.toggleAttribute('data-fire-chat-contrast', value.contrast !== 100);
  root.toggleAttribute('data-fire-sidebar-tint', value.tinted);
}
