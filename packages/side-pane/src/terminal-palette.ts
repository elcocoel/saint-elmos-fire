import type { ITheme } from '@xterm/xterm';
import { TERMINAL_COLOURS, terminalToken } from '@elmo/tokens/terminal-colours';
import { terminalHex, terminalSlot, type TerminalAppearance, type TerminalColors, type ThemeSlot } from './terminal-appearance';
import { terminalThemes } from './terminal-theme-catalog';

const paletteTokens = {
  background: '--surface-card', foreground: '--text-primary', cursor: '--text-primary', cursorAccent: '--surface-card',
  selectionBackground: '--text-selection', selectionInactiveBackground: '--accent-subtle',
  scrollbarSliderBackground: '--border', scrollbarSliderHoverBackground: '--text-tertiary',
  scrollbarSliderActiveBackground: '--text-secondary', overviewRulerBorder: '--surface-card',
  black: '--surface-sunken', red: '--status-error', green: '--status-success', yellow: '--status-warning', blue: '--fm-terminal-blue',
  magenta: '--fm-terminal-magenta', cyan: '--fm-terminal-cyan', white: '--text-secondary',
  brightBlack: '--text-tertiary', brightRed: '--health-error-text', brightGreen: '--health-ok-text', brightYellow: '--health-warn-text',
  brightBlue: '--fm-terminal-blue', brightMagenta: '--fm-terminal-magenta', brightCyan: '--fm-terminal-cyan', brightWhite: '--text-primary',
} satisfies Partial<Record<keyof ITheme, string>>;

export function terminalThemeColors(prefs: TerminalAppearance, mode: ThemeSlot): TerminalColors {
  const slot = terminalSlot(prefs, mode);
  const name = prefs[`${slot}Theme`];
  const base = Object.hasOwn(terminalThemes, name) ? terminalThemes[name] : prefs.imported.find(row => row.id === name)?.colors;
  return { ...base, ...prefs[`${slot}Colors`] };
}

function alpha(color: string | undefined, opacity: number) {
  const hex = terminalHex(color);
  return hex && opacity < 1 ? hex + Math.round(255 * opacity).toString(16).padStart(2, '0') : color;
}

/** A token's translucent `rgb(r g b / a)` as `#rrggbbaa`: xterm parses only hex and comma `rgba()` without a canvas, and
 * its canvas fallback refuses any alpha below one. Every other value passes as it is. */
export function terminalTokenColor(value: string): string {
  const match = value.match(/^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)\s*[/,]\s*([\d.]+)(%?)\s*\)$/i);
  if (!match) return value;
  const [r, g, b] = match.slice(1, 4).map(Number);
  const a = Number(match[4]) / (match[5] ? 100 : 1);
  if (![r, g, b].every(channel => channel! <= 255) || !(a >= 0 && a <= 1)) return value;
  return '#' + [r!, g!, b!, Math.round(a * 255)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

/** The terminal colours the window's theme sets itself (@elmo/tokens/terminal-colours.ts). */
function windowThemeColors(css: CSSStyleDeclaration): ITheme {
  const own: ITheme = {};
  for (const colour of TERMINAL_COLOURS) {
    const value = css.getPropertyValue(terminalToken(colour)).trim();
    if (value) own[colour] = terminalTokenColor(value);
  }
  // What sits on the background or continues it goes with it.
  return own.background ? { ...own, cursorAccent: own.background, overviewRulerBorder: own.background } : own;
}

/** Draw the window theme's palette as written when the user picked no overrides.
 *  Cursor colours alone leave automatic text contrast in place. */
export function drawsWindowTheme(element: HTMLElement, prefs: TerminalAppearance, mode: ThemeSlot): boolean {
  const colours = Object.keys(windowThemeColors(getComputedStyle(element)));
  return colours.some(key => key !== 'cursor' && key !== 'cursorAccent')
    && Object.keys(terminalThemeColors(prefs, mode)).length === 0;
}

export function terminalColors(css: CSSStyleDeclaration, prefs: TerminalAppearance, mode: ThemeSlot): ITheme {
  const baseline = Object.fromEntries(Object.entries(paletteTokens).map(([field, token]) =>
    [field, terminalTokenColor(css.getPropertyValue(token).trim())])) as ITheme;
  const { bold: _bold, ...colors } = terminalThemeColors(prefs, mode);
  return { ...baseline, ...windowThemeColors(css), ...colors };
}

export function terminalPalette(element: HTMLElement, prefs: TerminalAppearance, mode: ThemeSlot): ITheme {
  const palette = terminalColors(getComputedStyle(element), prefs, mode);
  return { ...palette, background: alpha(palette.background, prefs.backgroundOpacity), cursor: alpha(palette.cursor, prefs.cursorOpacity) };
}
