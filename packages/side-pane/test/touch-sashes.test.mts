// The iPad: "the edge between the side panel and all these vertical and horizontal edges are relatively hard to
// hit". On a coarse pointer every sash and divider is grabbed across Apple's 44 pt (--size-touch); the line it shows is
// unchanged, and a fine pointer (the Mac's mouse) keeps the narrow strip.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path: string) => readFileSync(new URL(`../../../${path}`, import.meta.url), 'utf8');
const coarse = (css: string) => [...css.matchAll(/@media \(pointer: coarse\) \{([\s\S]*?)\n\}/g)].map((m) => m[1]).join('\n');

test('--size-touch is Apple\'s 44 pt', () => {
  const tokens = read('packages/tokens/src/tokens.generated.css');
  const rem = Number(tokens.match(/--size-touch: ([\d.]+)rem;/)?.[1]);
  assert.equal(rem * 16, 44);
});

const sashes: Array<[string, string, RegExp]> = [
  ['the side panel and the tools edge', 'packages/side-pane/src/shell.css', /\.fm-sash\[data-sash-axis='row'\]::before \{[^}]*width: var\(--size-touch\)/],
  ['the side panel edge, panel above or below', 'packages/side-pane/src/shell.css', /\.fm-sash\[data-sash-axis='column'\]::before \{[^}]*height: var\(--size-touch\)/],
  ['a pane divider, side by side', 'packages/transcript/src/orca/orca-theme.css', /\.tab-group-split-resize-handle\.is-vertical::before \{[^}]*width: var\(--size-touch\)/],
  ['a pane divider, one above the other', 'packages/transcript/src/orca/orca-theme.css', /\.tab-group-split-resize-handle\.is-horizontal::before \{[^}]*height: var\(--size-touch\)/],
  ['the change history\'s line', 'packages/side-pane/src/changes-and-diff.css', /\.fm-history-sash::before \{[^}]*height: var\(--size-touch\)/],
  ['the dock\'s top line', 'packages/composer-voice/src/composer-fit.css', /\.se-control-dock-resize-handle \.se-resize-handle__target \{ inset: calc\(var\(--size-touch\) \/ -2\) 0; \}/],
];

for (const [name, path, rule] of sashes) {
  test(`a finger grabs ${name} across 44 pt, on a coarse pointer only`, () => {
    const css = read(path);
    assert.match(coarse(css), rule);
    const fine = css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/@media \(pointer: coarse\) \{[\s\S]*?\n\}/g, '');
    assert.doesNotMatch(fine, /--size-touch/, 'a mouse keeps the narrow strip');
  });
}
