/** The terminal's behaviour, the same on every Fire device (@elmo/surface/shared-settings). */
export const TERMINAL_PREFERENCES_KEY = 'fire.terminal.preferences';
/** What stays this device's own: its GPU, and its keyboard's Option key. Before, they were kept with the
 *  rest; a device that has none of its own yet reads them from there once. */
export const TERMINAL_DEVICE_KEY = 'fire.terminal.device';
const DEVICE_FIELDS = ['gpu', 'optionAsAlt'] as const;
export const TERMINAL_SCROLLBACK_PRESETS = [5000, 10000, 25000, 50000] as const;
export const TERMINAL_SCROLLBACK_LIMITS = { min: 1000, max: 50000, step: 1 };
export const TERMINAL_SPEED_LIMITS = {
  scrollSpeed: { min: 0.5, max: 3, step: 0.05 },
  fastScrollSpeed: { min: 1, max: 10, step: 0.5 },
  tuiScrollSpeed: { min: 1, max: 10, step: 1 },
};

const optionPolicies = ['auto', 'true', 'left', 'right', 'false'] as const;
const linkBehaviours = ['actions', 'open', 'none'] as const;
export type TerminalLinkBehaviour = typeof linkBehaviours[number];
const gpuPolicies = ['auto', 'on', 'off'] as const;
type OptionPolicy = typeof optionPolicies[number];
type OptionSide = 'left' | 'right';

export type TerminalPreferences = {
  scrollback: number;
  wordSeparator: string;
  scrollSpeed: number;
  fastScrollSpeed: number;
  tuiScrollSpeed: number;
  rightClickPaste: boolean;
  focusFollowsMouse: boolean;
  copyOnSelect: boolean;
  osc52: boolean;
  optionAsAlt: OptionPolicy;
  gpu: typeof gpuPolicies[number];
  inlineImages: boolean;
  /** Orca's terminalCopyTrimsGutter and terminalScrollOnUserInput: served by settings.get, which wins on every read
   *  (orca-terminal-settings.ts), as in Orca's web client. */
  copyTrimsGutter: boolean;
  scrollOnUserInput: boolean;
  /** Orca's keys settings.get doesn't serve: this client's own, with Orca's defaults (DEFAULT_LINK_OPENING_SETTINGS,
   *  terminalMinimumContrastRatio unset = automatic, terminalJISYenToBackslash false), as Orca's web client keeps them. */
  linkClickBehavior: TerminalLinkBehaviour;
  urlMiddleClickBehavior: TerminalLinkBehaviour;
  /** null: automatic (3 on dark backgrounds, 4.5 on light); 1 turns correction off; up to 21. */
  minimumContrast: number | null;
  jisYenToBackslash: boolean;
  /** Orca's claudeCodeThemeSync: Claude Code on this machine wears the terminal's colours. Off by default, as Orca. */
  claudeCodeThemeSync: boolean;
};

export const DEFAULT_TERMINAL_PREFERENCES: TerminalPreferences = {
  scrollback: 5000,
  wordSeparator: ' ()[]{}\',"`',
  scrollSpeed: 1.15,
  fastScrollSpeed: 5,
  tuiScrollSpeed: 1,
  rightClickPaste: false,
  focusFollowsMouse: false,
  copyOnSelect: false,
  osc52: true,
  optionAsAlt: 'auto',
  gpu: 'auto',
  inlineImages: true,
  copyTrimsGutter: true,
  scrollOnUserInput: true,
  linkClickBehavior: 'actions',
  urlMiddleClickBehavior: 'open',
  minimumContrast: null,
  jisYenToBackslash: false,
  claudeCodeThemeSync: false,
};

type StorageReader = Pick<Storage, 'getItem'>;
type StorageWriter = Pick<Storage, 'getItem' | 'setItem'>;
const changeEvent = 'fire:terminal-preferences';

function clamped(value: unknown, fallback: number, { min, max, step }: typeof TERMINAL_SCROLLBACK_LIMITS) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  const bounded = Math.min(max, Math.max(min, value));
  return Number((Math.round(bounded / step) * step).toFixed(2));
}

function boolean(value: unknown, fallback: boolean) {
  return typeof value === 'boolean' ? value : fallback;
}

export function normalizeTerminalPreferences(input: unknown): TerminalPreferences {
  const values = input && typeof input === 'object' ? input as Partial<TerminalPreferences> : {};
  const defaults = DEFAULT_TERMINAL_PREFERENCES;
  return {
    scrollback: clamped(values.scrollback, defaults.scrollback, TERMINAL_SCROLLBACK_LIMITS),
    wordSeparator: typeof values.wordSeparator === 'string' && values.wordSeparator.length
      ? values.wordSeparator.slice(0, 256) : defaults.wordSeparator,
    scrollSpeed: clamped(values.scrollSpeed, defaults.scrollSpeed, TERMINAL_SPEED_LIMITS.scrollSpeed),
    fastScrollSpeed: clamped(values.fastScrollSpeed, defaults.fastScrollSpeed, TERMINAL_SPEED_LIMITS.fastScrollSpeed),
    tuiScrollSpeed: clamped(values.tuiScrollSpeed, defaults.tuiScrollSpeed, TERMINAL_SPEED_LIMITS.tuiScrollSpeed),
    rightClickPaste: boolean(values.rightClickPaste, defaults.rightClickPaste),
    focusFollowsMouse: boolean(values.focusFollowsMouse, defaults.focusFollowsMouse),
    copyOnSelect: boolean(values.copyOnSelect, defaults.copyOnSelect),
    osc52: boolean(values.osc52, defaults.osc52),
    optionAsAlt: values.optionAsAlt && optionPolicies.includes(values.optionAsAlt) ? values.optionAsAlt : defaults.optionAsAlt,
    gpu: values.gpu && gpuPolicies.includes(values.gpu) ? values.gpu : defaults.gpu,
    inlineImages: boolean(values.inlineImages, defaults.inlineImages),
    copyTrimsGutter: boolean(values.copyTrimsGutter, defaults.copyTrimsGutter),
    scrollOnUserInput: boolean(values.scrollOnUserInput, defaults.scrollOnUserInput),
    linkClickBehavior: values.linkClickBehavior && linkBehaviours.includes(values.linkClickBehavior) ? values.linkClickBehavior : defaults.linkClickBehavior,
    urlMiddleClickBehavior: values.urlMiddleClickBehavior && linkBehaviours.includes(values.urlMiddleClickBehavior)
      ? values.urlMiddleClickBehavior : defaults.urlMiddleClickBehavior,
    minimumContrast: typeof values.minimumContrast === 'number' && Number.isFinite(values.minimumContrast)
      ? Math.min(21, Math.max(1, values.minimumContrast)) : null,
    jisYenToBackslash: boolean(values.jisYenToBackslash, defaults.jisYenToBackslash),
    claudeCodeThemeSync: boolean(values.claudeCodeThemeSync, defaults.claudeCodeThemeSync),
  };
}

function parsed(raw: string | null): Record<string, unknown> {
  try {
    const value = JSON.parse(raw ?? '{}') as unknown;
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
  } catch {
    return {};
  }
}
const split = (values: Record<string, unknown>) => {
  const shared = { ...values };
  const device: Record<string, unknown> = {};
  for (const field of DEVICE_FIELDS) {
    if (Object.hasOwn(shared, field)) device[field] = shared[field];
    delete shared[field];
  }
  return { shared, device };
};

export function readTerminalPreferences(storage: StorageReader, platform = ''): TerminalPreferences {
  const defaults = { ...DEFAULT_TERMINAL_PREFERENCES, rightClickPaste: platform === 'win32' };
  try {
    const copyOnSelect = storage.getItem('fire.terminal.copyOnSelect') === '1';
    const { shared, device: carried } = split(parsed(storage.getItem(TERMINAL_PREFERENCES_KEY)));
    const own = storage.getItem(TERMINAL_DEVICE_KEY);
    const device = own === null ? carried : split(parsed(own)).device;
    return normalizeTerminalPreferences({ ...defaults, copyOnSelect, ...shared, ...device });
  } catch {
    return defaults;
  }
}

export function saveTerminalPreferences(storage: StorageWriter, patch: Partial<TerminalPreferences>, platform = '') {
  const result = normalizeTerminalPreferences({ ...readTerminalPreferences(storage, platform), ...patch });
  const { shared, device } = split(result);
  storage.setItem(TERMINAL_PREFERENCES_KEY, JSON.stringify(shared));
  storage.setItem(TERMINAL_DEVICE_KEY, JSON.stringify(device));
  return readTerminalPreferences(storage, platform);
}

export function loadTerminalPreferences(platform: string) {
  try {
    return readTerminalPreferences(window.localStorage, platform);
  } catch {
    return { ...DEFAULT_TERMINAL_PREFERENCES, rightClickPaste: platform === 'win32' };
  }
}

export function setTerminalPreferences(patch: Partial<TerminalPreferences>, platform: string) {
  const saved = saveTerminalPreferences(window.localStorage, patch, platform);
  window.dispatchEvent(new Event(changeEvent));
  return saved;
}

export function watchTerminalPreferences(platform: string, update: (preferences: TerminalPreferences) => void) {
  const refresh = () => update(loadTerminalPreferences(platform));
  const external = (event: StorageEvent) => {
    if (event.key === TERMINAL_PREFERENCES_KEY || event.key === TERMINAL_DEVICE_KEY || event.key === null) refresh();
  };
  window.addEventListener(changeEvent, refresh);
  window.addEventListener('storage', external);
  return () => {
    window.removeEventListener(changeEvent, refresh);
    window.removeEventListener('storage', external);
  };
}

export function usesOptionAsAlt(policy: OptionPolicy, automatic: boolean, side: OptionSide | null) {
  if (policy === 'auto') return automatic;
  return policy === 'true' || policy === side;
}
