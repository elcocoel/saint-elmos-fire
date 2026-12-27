// What the browser draws itself (scroll bars, first of all) follows Fire's light or dark: without color-scheme the
// page's scroll bars stay bright white on Windows, also in the dark.
import assert from 'node:assert/strict';
import test from 'node:test';

import { emitCss } from '../src/emit.ts';

test("the browser's own parts are light or dark with the theme, by mode, so in every theme", () => {
  const schemes = [...emitCss().replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*color-scheme:[^{}]*)\}/g)]
    .map(([, on, said]) => [on!.trim().split(/,\s*/), /color-scheme: ([^;]+);/.exec(said!)![1]]);
  assert.deepEqual(schemes, [
    [[':root:not([data-constellation-theme])', "[data-constellation-mode='light']"], 'light'],
    [["[data-constellation-mode='dark']"], 'dark'],
    [["[data-constellation-mode='system']"], 'light dark'],
  ]);
});
