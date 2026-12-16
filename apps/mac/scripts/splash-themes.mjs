#!/usr/bin/env node
// Writes the launch screen's copy of Fire's own themes (Resources/fire-splash/themes.json): four colours per theme and
// mode, out of the generated token layer. The shells draw them before an engine or a page exists. Run it after the
// tokens change; apps/desktop/test/splash.test.mts fails while the copy is old. Themes the user makes aren't here: they
// come from the user's own settings (fire-splash/launch.js).
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const at = (path) => fileURLToPath(new URL(path, import.meta.url));
export const OUTPUT = at('../Resources/fire-splash/themes.json');
const NAMES = { background: 'background', text: 'text-primary', status: 'text-secondary', accent: 'accent' };

export function splashThemes() {
  const css = readFileSync(at('../../../packages/tokens/src/tokens.generated.css'), 'utf8');
  const page = readFileSync(at('../../fire/index.html'), 'utf8');
  const themes = {};
  for (const [, id, mode, body] of css.matchAll(/^\[data-constellation-theme='([\w-]+)'\]\[data-constellation-mode='(light|dark)'\] \{([^}]+)\}/gm)) {
    (themes[id] ??= {})[mode] = Object.fromEntries(Object.entries(NAMES).map(([key, name]) => {
      const value = new RegExp(`--${name}:\\s*(#[0-9a-f]{6});`, 'i').exec(body)?.[1];
      if (!value) throw Error(`${id} ${mode} has no plain --${name}`);
      return [key, value];
    }));
  }
  const fallback = /data-constellation-theme="([\w-]+)"/.exec(page)?.[1];
  if (!themes[fallback]) throw Error('Fire’s page names no default theme the tokens have');
  return JSON.stringify({ default: fallback, themes }, null, 2) + '\n';
}

if (process.argv[1] === fileURLToPath(import.meta.url)) writeFileSync(OUTPUT, splashThemes());
