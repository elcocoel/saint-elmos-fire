import { useSyncExternalStore } from 'react';

export const TERMINAL_APPEARANCE_KEY = 'fire.terminal.appearance';
export type ThemeSlot = 'light' | 'dark';

export const terminalColorRows = [
  ['foreground', 'Foreground'], ['background', 'Background'], ['cursor', 'Cursor'], ['cursorAccent', 'Cursor text'],
  ['selectionBackground', 'Selection background'], ['selectionForeground', 'Selection foreground'], ['bold', 'Bold text'],
  ['black', 'Black'], ['red', 'Red'], ['green', 'Green'], ['yellow', 'Yellow'], ['blue', 'Blue'], ['magenta', 'Magenta'],
  ['cyan', 'Cyan'], ['white', 'White'], ['brightBlack', 'Bright black'], ['brightRed', 'Bright red'],
  ['brightGreen', 'Bright green'], ['brightYellow', 'Bright yellow'], ['brightBlue', 'Bright blue'],
  ['brightMagenta', 'Bright magenta'], ['brightCyan', 'Bright cyan'], ['brightWhite', 'Bright white'],
] as const;
export type TerminalColor = typeof terminalColorRows[number][0];
export type TerminalColors = Partial<Record<TerminalColor, string>>;
export type ImportedTheme = { id: string; label: string; colors: TerminalColors };

export const terminalNumberOptions = {
  fontSize: { min: 8, max: 48, step: 1, defaultValue: 14, label: 'Font size', unit: 'px' },
  fontWeight: { min: 100, max: 900, step: 100, defaultValue: 300, label: 'Font weight', unit: '100–900' },
  fontWeightBold: { min: 100, max: 900, step: 100, defaultValue: 500, label: 'Bold font weight', unit: '100–900' },
  lineHeight: { min: 1, max: 3, step: 0.1, defaultValue: 1, label: 'Line height', unit: '1–3' },
  backgroundOpacity: { min: 0, max: 1, step: 0.05, defaultValue: 1, label: 'Background opacity', unit: '0–1' },
  paddingX: { min: 0, max: 512, step: 1, defaultValue: 4, label: 'Horizontal padding', unit: 'px' },
  paddingY: { min: 0, max: 512, step: 1, defaultValue: 4, label: 'Vertical padding', unit: 'px' },
  cursorOpacity: { min: 0, max: 1, step: 0.05, defaultValue: 1, label: 'Cursor opacity', unit: '0–1' },
  inactivePaneOpacity: { min: 0, max: 1, step: 0.05, defaultValue: 1, label: 'Inactive pane opacity', unit: '0–1' },
  dividerThickness: { min: 1, max: 32, step: 1, defaultValue: 1, label: 'Divider thickness', unit: 'px' },
};
export type TerminalNumber = keyof typeof terminalNumberOptions;
const numberFields = Object.keys(terminalNumberOptions) as TerminalNumber[];

export type TerminalAppearance = Record<TerminalNumber, number> & {
  fontFamily: string;
  ligatures: 'auto' | 'on' | 'off';
  separateLightTheme: boolean;
  darkTheme: string;
  lightTheme: string;
  darkColors: TerminalColors;
  lightColors: TerminalColors;
  darkDivider: string;
  lightDivider: string;
  cursorShape: 'block' | 'bar' | 'underline';
  cursorBlink: boolean;
  hidePointer: boolean;
  imported: ImportedTheme[];
};

const defaults: TerminalAppearance = {
  ...Object.fromEntries(numberFields.map(key => [key, terminalNumberOptions[key].defaultValue])) as Record<TerminalNumber, number>,
  fontFamily: '', ligatures: 'auto', separateLightTheme: true, darkTheme: '', lightTheme: '', darkColors: {}, lightColors: {},
  darkDivider: '', lightDivider: '', cursorShape: 'block', cursorBlink: true, hidePointer: false,
  imported: [],
};
const safeFont = /^[\p{L}\p{N} _.,+'-]{1,100}$/u;

export function terminalHex(value: unknown): string {
  if (typeof value !== 'string') return '';
  const hex = value.trim().replace(/^#/, '');
  if (/^[a-f0-9]{3}$/i.test(hex)) return '#' + [...hex.toLowerCase()].map(char => char + char).join('');
  return /^[a-f0-9]{6}$/i.test(hex) ? '#' + hex.toLowerCase() : '';
}

export function normalizeTerminalColors(input: unknown): TerminalColors {
  if (!input || typeof input !== 'object') return {};
  const colors = input as TerminalColors;
  return Object.fromEntries(terminalColorRows.flatMap(([key]) => {
    const hex = terminalHex(colors[key]);
    return hex ? [[key, hex]] : [];
  }));
}

export function normalizeTerminalAppearance(raw: unknown): TerminalAppearance {
  const candidate = raw && typeof raw === 'object' ? raw as Partial<TerminalAppearance> : {};
  const picked = (key: 'darkTheme' | 'lightTheme') => typeof candidate[key] === 'string' ? candidate[key].slice(0, 160) : '';
  const imported = (Array.isArray(candidate.imported) ? candidate.imported : []).slice(0, 80).flatMap(item => {
    if (!item || typeof item.id !== 'string' || !/^imported:[a-z0-9-]{1,80}$/.test(item.id) ||
      typeof item.label !== 'string' || !item.label.trim()) return [];
    const colors = normalizeTerminalColors(item.colors);
    return Object.keys(colors).length ? [{ id: item.id, label: item.label.trim().slice(0, 100), colors }] : [];
  });
  return {
    ...defaults,
    ...Object.fromEntries(numberFields.map(key => {
      const option = terminalNumberOptions[key];
      const value = candidate[key];
      return [key, typeof value === 'number' && Number.isFinite(value)
        ? Math.max(option.min, Math.min(option.max, value)) : option.defaultValue];
    })),
    fontFamily: typeof candidate.fontFamily === 'string' && safeFont.test(candidate.fontFamily) ? candidate.fontFamily : '',
    ligatures: candidate.ligatures === 'on' || candidate.ligatures === 'off' ? candidate.ligatures : 'auto',
    separateLightTheme: candidate.separateLightTheme !== false,
    darkTheme: picked('darkTheme'), lightTheme: picked('lightTheme'),
    darkColors: normalizeTerminalColors(candidate.darkColors), lightColors: normalizeTerminalColors(candidate.lightColors),
    darkDivider: terminalHex(candidate.darkDivider), lightDivider: terminalHex(candidate.lightDivider),
    cursorShape: candidate.cursorShape === 'underline' || candidate.cursorShape === 'bar' ? candidate.cursorShape : 'block',
    cursorBlink: candidate.cursorBlink !== false, hidePointer: candidate.hidePointer === true,
    imported,
  };
}

let memory = '';
const listeners = new Set<() => void>();
function serialized(): string {
  try { return localStorage.getItem(TERMINAL_APPEARANCE_KEY) ?? ''; }
  catch { return memory; }
}
function decode(raw: string): TerminalAppearance {
  try { return normalizeTerminalAppearance(JSON.parse(raw)); }
  catch { return defaults; }
}

export function readTerminalAppearance(): TerminalAppearance { return decode(serialized()); }
export function watchTerminalAppearance(listener: () => void) {
  listeners.add(listener);
  const changed = (event: StorageEvent) => { if (!event.key || event.key === TERMINAL_APPEARANCE_KEY) listener(); };
  const browser = typeof window === 'undefined' ? null : window;
  browser?.addEventListener?.('storage', changed);
  return () => { listeners.delete(listener); browser?.removeEventListener?.('storage', changed); };
}

export function useTerminalAppearance() {
  return decode(useSyncExternalStore(watchTerminalAppearance, serialized, () => ''));
}

export function saveTerminalAppearance(update: Partial<TerminalAppearance>) {
  memory = JSON.stringify(normalizeTerminalAppearance({ ...readTerminalAppearance(), ...update }));
  try { localStorage.setItem(TERMINAL_APPEARANCE_KEY, memory); } catch { /* The in-memory value lasts for this tab. */ }
  for (const listener of listeners) listener();
}

export function terminalSlot(prefs: TerminalAppearance, mode: ThemeSlot): ThemeSlot {
  return mode === 'light' && prefs.separateLightTheme ? 'light' : 'dark';
}
export function terminalDisplaySlot(root: HTMLElement): ThemeSlot {
  const mode = root.dataset.constellationMode;
  return mode === 'dark' || mode !== 'light' && matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}
export function terminalFont(prefs: TerminalAppearance, fallback: string): string {
  return prefs.fontFamily ? `"${prefs.fontFamily}", ${fallback || 'monospace'}` : fallback;
}
