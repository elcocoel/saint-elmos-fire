import { JSON_SCHEMA, load } from 'js-yaml';
import { normalizeTerminalColors, terminalHex, type TerminalAppearance, type TerminalColor, type TerminalColors } from '@elmo/side-pane/terminal-appearance';

export type TerminalImportFormat = 'kitty' | 'ghostty' | 'warp' | 'yaml';
export type TerminalImport = { label: string; colors: TerminalColors; settings: Partial<TerminalAppearance> };
export const terminalImportLimit = 128 * 1024;
const ansi: TerminalColor[] = ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white',
  'brightBlack', 'brightRed', 'brightGreen', 'brightYellow', 'brightBlue', 'brightMagenta', 'brightCyan', 'brightWhite'];
const configColors: Record<string, TerminalColor> = {
  foreground: 'foreground', background: 'background', cursor: 'cursor', 'cursor-color': 'cursor',
  'cursor-text': 'cursorAccent', 'cursor-text-color': 'cursorAccent', 'cursor-text-color-override': 'cursorAccent',
  'selection-background': 'selectionBackground', 'selection-foreground': 'selectionForeground',
  'bold-color': 'bold',
};

type MapValue = Record<string, unknown>;
function mapping(value: unknown): MapValue {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as MapValue : {};
}
function unquote(value: string) {
  const trim = value.trim();
  return /^(['"]).*\1$/.test(trim) ? trim.slice(1, -1) : trim;
}

function configTheme(contents: string, format: 'kitty' | 'ghostty') {
  const colors: TerminalColors = {};
  const numbers: Record<string, number> = {};
  const settings: Partial<TerminalAppearance> = {};
  for (const line of contents.split(/\r?\n/)) {
    const match = (format === 'ghostty' ? /^\s*([\w-]+)\s*=\s*(.+)$/ : /^\s*([\w-]+)\s+(.+)$/).exec(line);
    if (!match) continue;
    const field = match[1].replaceAll('_', '-');
    const value = unquote(match[2]);
    const palette = field === 'palette' ? /^(\d+)\s*=\s*(.+)$/.exec(value) : null;
    const kittyIndex = /^color(\d{1,2})$/.exec(field);
    const key = palette ? ansi[Number(palette[1])] : kittyIndex ? ansi[Number(kittyIndex[1])]
      : Object.hasOwn(configColors, field) ? configColors[field] : undefined;
    const color = terminalHex(palette?.[2] ?? value);
    if (key && color) colors[key] = color;
    if (field === 'font-family') settings.fontFamily = value;
    if (field === 'cursor-shape' || field === 'cursor-style') {
      const shape = value === 'beam' ? 'bar' : value;
      if (shape === 'block' || shape === 'bar' || shape === 'underline') settings.cursorShape = shape;
    }
    if (field === 'cursor-style-blink') settings.cursorBlink = value === 'true';
    if (field === 'cursor-blink-interval' && Number.isFinite(Number(value))) settings.cursorBlink = Number(value) !== 0;
    if (['font-size', 'background-opacity', 'window-padding-x', 'window-padding-y', 'window-padding-width'].includes(field)) {
      const first = Number(value.split(/\s+/)[0]);
      if (Number.isFinite(first)) numbers[field] = first;
    }
  }
  const numericFields = { 'font-size': 'fontSize', 'background-opacity': 'backgroundOpacity', 'window-padding-x': 'paddingX',
    'window-padding-y': 'paddingY' } as const;
  if (numbers['window-padding-width'] !== undefined) {
    settings.paddingX = numbers['window-padding-width'];
    settings.paddingY = numbers['window-padding-width'];
  }
  for (const [field, target] of Object.entries(numericFields)) if (numbers[field] !== undefined) settings[target] = numbers[field];
  return { colors, settings };
}

function yamlTheme(contents: string) {
  const parsed = mapping(load(contents, { schema: JSON_SCHEMA }));
  const definitions = mapping(parsed.colors);
  const primary = mapping(definitions.primary);
  const cursor = mapping(definitions.cursor);
  const selection = mapping(definitions.selection);
  const terminal = mapping(parsed.terminal_colors);
  const extra = mapping(parsed.terminal);
  const color = (value: unknown) => terminalHex(value) || terminalHex(mapping(value).top) || terminalHex(mapping(value).bottom);
  const normal = { ...mapping(definitions.normal), ...mapping(terminal.normal) };
  const bright = { ...mapping(definitions.bright), ...mapping(terminal.bright) };
  const foreground = color(primary.foreground) || color(parsed.foreground);
  const background = color(primary.background) || color(parsed.background);
  const colors = normalizeTerminalColors({
    ...definitions, ...extra,
    foreground, background, cursor: cursor.cursor || parsed.cursor, cursorAccent: cursor.text,
    selectionBackground: selection.background, selectionForeground: selection.text,
    ...Object.fromEntries(ansi.slice(0, 8).flatMap((name, index) => [[name, normal[name]], [ansi[index + 8], bright[name]]])),
  });
  return { colors, settings: {}, title: parsed.name };
}

export function parseTerminalImport(contents: string, filename: string, format: TerminalImportFormat): TerminalImport {
  if (new TextEncoder().encode(contents).length > terminalImportLimit) throw new Error('File exceeds 128 KB.');
  const result = format === 'kitty' || format === 'ghostty' ? configTheme(contents, format) : yamlTheme(contents);
  if (!Object.keys(result.colors).length && !Object.keys(result.settings).length) throw new Error('No supported settings found.');
  const title = 'title' in result && typeof result.title === 'string' ? result.title : '';
  return { label: (title.trim() || filename.replace(/\.(yaml|yml|conf)$/i, '') || 'Imported theme').slice(0, 100),
    colors: result.colors, settings: result.settings };
}
