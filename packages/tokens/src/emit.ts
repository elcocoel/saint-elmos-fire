// Fire host file. Not wired into the app.
//
// Writes tokens.generated.css from layer.ts. Never edit the CSS by hand.
//   node packages/tokens/src/emit.ts           regenerate (from the repo root)
//   node packages/tokens/src/emit.ts --check   exit 1 if stale, or if any gate fails
//
// Same shape as the original Fire's emitter and Petals':
// one typed source, a deterministic emitter, a freshness check and a 4.5:1 contrast gate.
//
// The CSS writer itself is css.ts (moved unchanged): the page compiles a theme the user makes with the
// same code (made-themes.ts), and this file keeps only what needs Node (the file, the gates, the command line).

import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { emitCss as emitLayerCss } from './css.ts';
import {
  buildLayer,
  collisionFailures,
  completenessFailures,
  uniformityFailures,
  DEFAULT_THEME_ID,
  fireFailures,
  glassContrast,
  glassFailures,
  ruleFailures,
  type Layer,
} from './layer.ts';

export const OUTPUT = fileURLToPath(new URL('./tokens.generated.css', import.meta.url));

export const emitCss = (layer: Layer = buildLayer()): string => emitLayerCss(layer, DEFAULT_THEME_ID);

function gates(): string[] {
  return [...fireFailures(), ...completenessFailures(), ...collisionFailures(), ...uniformityFailures(), ...glassFailures(), ...ruleFailures()];
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  const failures = gates();
  for (const f of failures) console.error(`tokens: ${f}`);
  const css = emitCss();
  if (process.argv.includes('--check')) {
    let stale = false;
    try {
      stale = readFileSync(OUTPUT, 'utf8') !== css;
    } catch {
      stale = true;
    }
    if (stale) console.error(`tokens: ${OUTPUT} is stale. Run: node packages/tokens/src/emit.ts`);
    if (stale || failures.length > 0) process.exit(1);
    const cases = glassContrast();
    const lowest = cases.reduce((a, b) => (b.ratio < a.ratio ? b : a));
    console.log(
      `tokens: up to date; Fire's pairs pass; ${cases.length} glass cases pass (lowest ${lowest.ratio.toFixed(2)}:1, ${lowest.theme}.${lowest.mode} ${lowest.name})`,
    );
  } else {
    if (failures.length > 0) process.exit(1);
    writeFileSync(OUTPUT, css);
    console.log(`tokens: wrote ${OUTPUT}`);
  }
}
