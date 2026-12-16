// What the user selects is the theme's: the band the voice lights as it speaks, one step stronger (presentation.ts
// selectionPaint, --text-selection), in the chat, the terminal and the file editor, with the words keeping their colour.
// One rule (shell.css), held here: every theme gives it and its words read on it, and no other ::selection exists in Fire
// but the composer's, whose pixels are frozen.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { normalizeTerminalAppearance } from '@elmo/side-pane/terminal-appearance';
import { terminalColors, terminalTokenColor } from '@elmo/side-pane/terminal-palette';
import { CONTRAST_MINIMUM, glassContrast, MODES, THEMES, themeBlock } from '../../../packages/tokens/src/layer.ts';
import { compileMadeTheme } from '../../../packages/tokens/src/made-themes.ts';
import { parsePaint } from '../../../packages/tokens/src/paint.ts';

const root = new URL('../../../', import.meta.url);
const read = (path: string) => readFileSync(new URL(path, root), 'utf8');

/** Every ::selection Fire writes, by file, and why each may be there. */
const ALLOWED: ReadonlyMap<string, readonly { rule: string; why: string }[]> = new Map([
  ['packages/side-pane/src/shell.css', [
    { rule: ':not(.se-control-dock, .se-control-dock *)::selection { background-color: var(--text-selection, Highlight); }',
      why: 'the rule: everything but the composer selects in the theme' },
    { rule: '.se-control-dock::selection, .se-control-dock ::selection { background-color: Highlight; }',
      why: 'the composer keeps the system selection (its pixels are frozen); Chromium passes ::selection from parent to child, so the dock names the system colour' },
  ]],
]);

const SKIP = new Set(['node_modules', 'dist', 'out', 'build', 'release', '.vite']);
const SOURCE = /\.(css|ts|tsx|mts|html)$/;
const HERE = 'apps/fire/test/selection-colour.test.mts';

function sources(dir: string): string[] {
  return readdirSync(new URL(dir, root), { withFileTypes: true }).flatMap((entry) => {
    if (SKIP.has(entry.name)) return [];
    const path = `${dir}/${entry.name}`;
    if (entry.isDirectory()) return sources(path);
    return SOURCE.test(entry.name) && path !== HERE ? [path] : [];
  });
}

/** A file's ::selection rules, comments left out, one line each. */
function selectionRules(text: string): string[] {
  if (!/::(?:-moz-)?selection/.test(text)) return [];
  const code = text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  return [...code.matchAll(/[^{};]*::(?:-moz-)?selection[^{};]*\{[^}]*\}/g)].map((match) => match[0].replace(/\s+/g, ' ').trim());
}

const selected = (cases: ReturnType<typeof glassContrast>) => cases.filter((c) => c.name.includes(' selected'));

test('every theme, light and dark, selects with its voice band one step stronger', () => {
  for (const theme of THEMES) {
    const block = themeBlock(theme);
    for (const kind of MODES) {
      const band = parsePaint(block.modes[kind].accentSubtle!);
      const selection = parsePaint(block.modes[kind].textSelection!);
      const where = `${theme.id} ${kind}`;
      assert.ok(selection.alpha < 1, `${where}: a selection is translucent, so the words keep their colour`);
      if (band.alpha >= 1) continue;
      assert.deepEqual(selection.rgb, band.rgb, `${where}: the band's colour`);
      assert.ok(selection.alpha >= band.alpha && selection.alpha <= band.alpha * 2 + 0.005,
        `${where}: between the band and twice it (${band.alpha} → ${selection.alpha})`);
    }
  }
});

test('main and secondary words read on a selection, on the page and on a card, in every theme', () => {
  const cases = selected(glassContrast(THEMES));
  assert.equal(cases.length, THEMES.length * MODES.length * 4);
  for (const c of cases) assert.ok(c.ratio >= CONTRAST_MINIMUM, `${c.theme} ${c.mode} ${c.name}: ${c.ratio.toFixed(2)}:1`);
});

test('a made theme selects the same way, gated the same way', () => {
  const dir = 'engine/fire_engine/themes';
  const files = readdirSync(new URL(dir, root)).filter((name) => name.endsWith('.json'));
  assert.ok(files.length > 0);
  for (const name of files) {
    const made = compileMadeTheme(JSON.parse(read(`${dir}/${name}`)));
    assert.ok((made.css.match(/--text-selection: rgb\(/g) ?? []).length >= MODES.length, `${name}: --text-selection in light and dark`);
    for (const c of selected(glassContrast([made.family]))) assert.ok(c.ratio >= CONTRAST_MINIMUM, `${name} ${c.mode} ${c.name}: ${c.ratio.toFixed(2)}:1`);
  }
});

test('one ::selection rule in Fire, and the composer keeps the system selection', () => {
  const found = new Map<string, string[]>();
  for (const path of [...sources('packages'), ...sources('apps')]) {
    const rules = selectionRules(read(path));
    if (rules.length) found.set(path, rules);
  }
  const allowed = new Map([...ALLOWED].map(([path, rows]) => [path, rows.map((row) => row.rule)]));
  assert.deepEqual(found, allowed,
    'A new ::selection overrides the theme\'s selection (shell.css). Draw it with --text-selection, or add it to ALLOWED with the reason.');
});

test('the terminal and the file editor select with the same token, the words keeping their colour', () => {
  const tokens = new Map([['--text-selection', 'rgb(203 188 157 / 0.36)'], ['--accent-subtle', 'rgb(203 188 157 / 0.18)'],
    ['--surface-card', '#f9fafb'], ['--text-primary', '#171717']]);
  const css = { getPropertyValue: (key: string) => tokens.get(key) ?? '' } as CSSStyleDeclaration;
  const palette = terminalColors(css, normalizeTerminalAppearance({}), 'light');
  assert.equal(palette.selectionBackground, '#cbbc9d5c');
  assert.equal(palette.selectionInactiveBackground, '#cbbc9d2e');
  assert.equal(palette.selectionForeground, undefined);
  assert.equal(palette.background, '#f9fafb');
  assert.equal(terminalTokenColor('rgba(1, 2, 3, 0.5)'), '#01020380');
  assert.equal(terminalTokenColor('rgb(1 2 3 / 50%)'), '#01020380');
  assert.equal(terminalTokenColor('color-mix(in srgb, red, blue)'), 'color-mix(in srgb, red, blue)');
  assert.match(read('packages/files/src/orca/lib/monaco-token-theme.ts'), /'editor\.selectionBackground': '--text-selection'/);
});
