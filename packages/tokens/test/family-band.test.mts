// The band behind a workspace family in the sidebar: the same quiet step off the panel's card in every theme.
import assert from 'node:assert/strict';
import test from 'node:test';

import { MODES, THEMES } from '../src/layer.ts';
import { flatten, lightness, solid } from '../src/paint.ts';
import { FAMILY_BAND_STEP, fills, modePaints } from '../src/presentation.ts';

test('the family band is one strength in every theme, light and dark, and the selected row stands off it at least as far', () => {
  for (const theme of THEMES) {
    for (const kind of MODES) {
      const paints = modePaints(theme.modes[kind], kind);
      const { familyBand, familySelected } = fills(kind, theme.modes[kind], paints);
      const band = flatten([solid(paints.card), familyBand]);
      const step = Math.abs(lightness(band) - lightness(paints.card));
      assert.ok(step >= FAMILY_BAND_STEP && step < FAMILY_BAND_STEP + 1, `${theme.id}.${kind}: the band is ${step.toFixed(1)} off the card`);
      const selected = lightness(flatten([solid(band), familySelected])) - lightness(band);
      assert.ok(selected >= FAMILY_BAND_STEP - 0.5, `${theme.id}.${kind}: the selected row is ${selected.toFixed(1)} off the band`);
    }
  }
});
