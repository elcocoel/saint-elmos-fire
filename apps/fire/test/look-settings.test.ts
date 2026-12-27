import assert from 'node:assert/strict';
import { test } from 'node:test';
import { normalizeTerminalAppearance, terminalFont } from '@elmo/side-pane/terminal-appearance';
import { drawsWindowTheme, terminalColors, terminalThemeColors } from '@elmo/side-pane/terminal-palette';
import { parseTerminalImport } from '@elmo/fire-floor/appearance/terminal-theme-import';
import { normalizeAppearance } from '@elmo/fire-floor/appearance/preferences';

test('look settings validate untrusted preferences and keep independent palette overrides', () => {
  const look = normalizeTerminalAppearance({
    fontSize: 27, fontFamily: 'JetBrains Mono', cursorOpacity: -2, cursorShape: 'outside',
    darkTheme: 'Dracula', lightTheme: 'Builtin Tango Light', darkColors: { brightGreen: '#abc', cursor: 'url(a)' },
    lightColors: { black: '#708090' }, separateLightTheme: true,
  });
  assert.equal(look.fontSize, 27);
  assert.equal(look.cursorOpacity, 0);
  assert.equal(look.cursorShape, 'block');
  assert.equal(terminalFont(look, 'monospace'), '"JetBrains Mono", monospace');
  assert.equal(terminalThemeColors(look, 'dark').brightGreen, '#aabbcc');
  assert.equal(terminalThemeColors(look, 'light').black, '#708090');
  assert.equal(terminalThemeColors({ ...look, separateLightTheme: false }, 'light').brightGreen, '#aabbcc');
  assert.equal(terminalThemeColors(look, 'dark').cursor, '#f8f8f2');
});

test('config imports use supported presentation fields without following includes', () => {
  const kitty = parseTerminalImport('include /existing/config\nfont_family JetBrains Mono\nfont_size 16\ncolor1 #aabbcc\ncursor_shape beam', 'kitty.conf', 'kitty');
  assert.deepEqual(kitty, { label: 'kitty', colors: { red: '#aabbcc' }, settings: { fontFamily: 'JetBrains Mono', fontSize: 16, cursorShape: 'bar' } });
  const ghostty = parseTerminalImport('palette = 12=#cdac10\nbackground = 112233\nfont-size = 15\nwindow-padding-x = 12', 'config', 'ghostty');
  assert.deepEqual(ghostty, { label: 'config', colors: { brightBlue: '#cdac10', background: '#112233' }, settings: { fontSize: 15, paddingX: 12 } });
  assert.throws(() => parseTerminalImport('include /existing/config', 'kitty.conf', 'kitty'), /Nothing to import/);
});

test('YAML and Warp themes keep both ANSI palettes and reject invalid documents', () => {
  const warp = parseTerminalImport(`name: Warp scratch
background: '#0d1e2f'
foreground: '#f4f6f7'
terminal_colors:
  normal:
    red: '#da4635'
  bright:
    green: '#3ec46a'
`, 'scratch.yaml', 'warp');
  assert.deepEqual(warp.colors, { background: '#0d1e2f', foreground: '#f4f6f7', red: '#da4635', brightGreen: '#3ec46a' });
  const yaml = parseTerminalImport(`colors:
  primary:
    background: '#112233'
    foreground: '#ffeedd'
  cursor:
    text: '#ededed'
    cursor: '#c0ffee'
`, 'demo.yml', 'yaml');
  assert.deepEqual(yaml.colors, { background: '#112233', foreground: '#ffeedd', cursor: '#c0ffee', cursorAccent: '#ededed' });
  assert.throws(() => parseTerminalImport('a: !unexpected value', 'unknown.yml', 'yaml'));
  assert.throws(() => parseTerminalImport('x'.repeat(131_073), 'over.yml', 'yaml'), /up to 128 KB/);
});

test('older Fire appearance profiles keep their current app and icon themes', () => {
  const old = normalizeAppearance({ ideFont: 'Inter', statusBar: false });
  assert.equal(old.ideFont, 'Inter');
  assert.equal(old.statusBar, false);
  assert.equal(old.lightAppTheme, '');
  assert.equal(old.darkAppTheme, '');
  assert.equal(old.iconTheme, 'built-in');
  const updated = normalizeAppearance({ lightAppTheme: 'match-terminal', darkAppTheme: 'dark', iconTheme: 'file-types', chatMatchTerminal: true });
  assert.equal(updated.lightAppTheme, 'match-terminal');
  assert.equal(updated.darkAppTheme, 'dark');
  assert.equal(updated.iconTheme, 'file-types');
  assert.equal(updated.chatMatchTerminal, true);
});

test('effective terminal colors merge a one-color override or import with the selected base independently', () => {
  const css = {
    getPropertyValue: (key: string) => new Map([['--surface-card', '#f9fafb'], ['--text-primary', '#171717']]).get(key) ?? '',
  } as CSSStyleDeclaration;
  const look = normalizeTerminalAppearance({
    separateLightTheme: true,
    lightColors: { background: '#ddeeff' },
    darkTheme: 'imported:partial',
    imported: [{ id: 'imported:partial', label: 'Partial', colors: { foreground: '#ededed' } }],
  });
  const light = terminalColors(css, look, 'light');
  assert.equal(light.background, '#ddeeff');
  assert.equal(light.foreground, '#171717');
  const dark = terminalColors(css, look, 'dark');
  assert.equal(dark.background, '#f9fafb');
  assert.equal(dark.foreground, '#ededed');
});

test('a window theme that sets only the cursor keeps automatic terminal text contrast', (t) => {
  const tokens: Record<string, string> = { '--terminal-cursor': '#cbbc9d' };
  const css = { getPropertyValue: (key: string) => tokens[key] ?? '' } as CSSStyleDeclaration;
  const before = globalThis.getComputedStyle;
  globalThis.getComputedStyle = () => css;
  t.after(() => { globalThis.getComputedStyle = before; });
  const node = {} as HTMLElement;
  const plain = normalizeTerminalAppearance({});

  assert.equal(terminalColors(css, plain, 'dark').cursor, '#cbbc9d');
  assert.equal(drawsWindowTheme(node, plain, 'dark'), false);
  tokens['--terminal-blue'] = '#458588';
  assert.equal(drawsWindowTheme(node, plain, 'dark'), true);
  const picked = normalizeTerminalAppearance({ darkColors: { blue: '#0000ff' } });
  assert.equal(drawsWindowTheme(node, picked, 'dark'), false);
});

test("a theme's own terminal colours show over the defaults, and the user's choice in Settings over them", () => {
  const css = (tokens: Record<string, string>) => ({ getPropertyValue: (key: string) => tokens[key] ?? '' }) as CSSStyleDeclaration;
  const defaults = { '--surface-card': '#f9fafb', '--text-primary': '#171717', '--status-error': '#7f072a', '--fm-terminal-blue': '#526ccc' };
  const own = { ...defaults, '--terminal-background': '#282828', '--terminal-blue': '#458588' };
  const plain = normalizeTerminalAppearance({});

  const today = terminalColors(css(defaults), plain, 'dark');
  assert.equal(today.background, '#f9fafb');
  assert.equal(today.cursorAccent, '#f9fafb');
  assert.equal(today.blue, '#526ccc');

  const themed = terminalColors(css(own), plain, 'dark');
  assert.equal(themed.background, '#282828');
  assert.equal(themed.cursorAccent, '#282828');
  assert.equal(themed.blue, '#458588');
  assert.equal(themed.red, '#7f072a', 'what the theme leaves out is as before');

  const picked = terminalColors(css(own), normalizeTerminalAppearance({ darkColors: { blue: '#0000ff' } }), 'dark');
  assert.equal(picked.blue, '#0000ff');
  assert.equal(picked.background, '#282828');
});
