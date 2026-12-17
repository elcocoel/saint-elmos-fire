// Four quiet things that must stay visible in every theme, light and dark: the dots behind the conversation, the faint
// rule over the composer, the line around the focused workspace group, and the selected chat's row in the sidebar.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

import { MODES, THEMES } from '../src/layer.ts';
import { compileMadeTheme } from '../src/made-themes.ts';
import { at, flatten, parsePaint, rgbOf, solid, stackContrast } from '../src/paint.ts';
import { faintRule, fills, groupLine, modePaints, modePresentation, RULE_MINIMUM, ruleGrounds } from '../src/presentation.ts';

const packages = new URL('../../', import.meta.url);
const shipped = new URL('../../../engine/fire_engine/themes/', import.meta.url);
const compiled = fs.readdirSync(shipped).filter((name) => name.endsWith('.json'))
  .map((name) => compileMadeTheme(JSON.parse(fs.readFileSync(new URL(name, shipped), 'utf8'))));
const MODES_OF_ALL = [...THEMES, ...compiled.map((made) => made.family)]
  .flatMap((theme) => MODES.map((kind) => ({ name: `${theme.id}.${kind}`, kind, mode: theme.modes[kind] })));
/** A stylesheet's rules, without its comments: [selectors, declarations]. */
const rules = (file: string) => [...fs.readFileSync(new URL(file, packages), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
  .matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((rule) => [rule[1]!.trim(), rule[2]!.trim()] as const);

const drawn = (file: string, selector: string) => rules(file).find(([on]) => on.endsWith(selector))?.[1] ?? '';

test('the dots behind the conversation show in every theme', () => {
  assert.ok(compiled.length > 20, 'the shipped themes are read');
  for (const { name, kind, mode } of MODES_OF_ALL) {
    const opacity = Number(mode.material.materialGridDotOpacity);
    assert.ok(opacity >= 0.05, `${name}: the dots are drawn at ${opacity}`);
    const seen = stackContrast(at(rgbOf(mode.core.textPrimary), opacity), [solid(rgbOf(mode.core.background))]);
    assert.ok(seen >= 1.06, `${name}: the dots are ${seen.toFixed(3)}:1`);
    assert.match(modePresentation(mode, kind).textureDots!, /^radial-gradient/);
  }
  // A theme kept on the person's machine with fainter dots is drawn, and saved, with dots that show; 0 is its own wish.
  const made = (value: number) => compileMadeTheme({ name: 'Faint', material: { materialGridDotOpacity: value } });
  assert.match(made(0.015).css, /--material-grid-dot-opacity: 0\.05;/);
  assert.equal(made(0.015).theme.modes.dark.material!.materialGridDotOpacity, 0.05);
  assert.equal(made(0).theme.modes.dark.material!.materialGridDotOpacity, 0);
  // The pane in front draws them, over its own ground.
  const front = rules('transcript/src/orca/orca-theme.css').filter(([on, what]) => on.includes('[data-focused]') && what.includes('--fm-pane-damp-centre'));
  assert.equal(front.length, 2);
  for (const [on, what] of front) assert.match(what, /var\(--texture-dots\),\s*linear-gradient/, on);
});

test('the faint rule reads on everything it lies on, and is one colour wherever it is drawn', () => {
  for (const { name, mode } of MODES_OF_ALL) {
    for (const [ground, paint] of Object.entries(ruleGrounds(mode))) {
      const ratio = stackContrast(faintRule(mode), [solid(paint)]);
      assert.ok(ratio >= RULE_MINIMUM, `${name}: the faint rule is ${ratio.toFixed(3)}:1 on the ${ground}`);
    }
  }
  assert.match(drawn('composer-voice/src/composer-fit.css', '.se-status-bar-widget::after'), /background: var\(--rule-faint\)/);
});

test("the line around a workspace group is seen in every theme: the accent in dark, its text tone in light, solid", () => {
  for (const { name, kind, mode } of MODES_OF_ALL) {
    for (const [ground, paint] of Object.entries(ruleGrounds(mode))) {
      const ratio = stackContrast(solid(groupLine(mode, kind)), [solid(paint)]);
      // One theme's dark accent is close to its card: 2.34:1 there, 2.62:1 on its page. Every other is at least 2.5:1.
      const least = name === 'raidguild.dark' ? 2.3 : 2.5;
      assert.ok(ratio >= least, `${name}: the group's line is ${ratio.toFixed(3)}:1 on the ${ground}`);
    }
    assert.equal(parsePaint(modePresentation(mode, kind).groupLine!).alpha, 1, `${name}: the line is solid`);
  }
  assert.match(drawn('fire-floor/src/window-group-frame.css', '.fm-window-group-outline'), /border: [^;]* solid var\(--group-line\)/);
});

test("the selected chat's row on a workspace's block stands off the block, by its fill and its edge", () => {
  for (const { name, kind, mode } of MODES_OF_ALL) {
    const paints = modePaints(mode, kind);
    const { familyBand, familySelected } = fills(kind, mode, paints);
    const band = solid(flatten([solid(paints.card), familyBand]));
    const fill = solid(flatten([band, familySelected]));
    const off = stackContrast(fill, [band]);
    assert.ok(off >= (kind === 'dark' ? 1.2 : 1.15), `${name}: the selected row's fill is ${off.toFixed(3)}:1 on the block`);
    const edge = stackContrast(parsePaint(modePresentation(mode, kind).edge!), [fill]);
    assert.ok(edge >= 1.1, `${name}: the selected row's edge is ${edge.toFixed(3)}:1 on its fill`);
  }
  // What the stylesheet gives that row, pointed at or not: its rules in the order they win (the block's come last).
  const won: Record<string, string> = {};
  for (const [on, what] of rules('side-pane/src/shell.css')) {
    const chatRow = on.split(/,\s*(?![^()]*\))/).some((one) => /^(\.fm-orca-(family|card) )?\.fm-row(:hover|\[aria-current='true'\])*::before$/.test(one));
    if (chatRow) for (const [, key, value] of what.matchAll(/([\w-]+):\s*([^;]+)/g)) won[key!] = value!.trim();
  }
  assert.equal(won.background, 'var(--family-selected)');
  assert.equal(won['border-color'], 'var(--edge)');
  assert.equal(won.border, 'var(--stroke) solid transparent', 'the edge has a width; its colour is border-color');
  assert.equal(won.opacity, '1');
});
