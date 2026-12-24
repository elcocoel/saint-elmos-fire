// A field in a window turns to its "in use" fill when the user types in it (packages/ui/src/overlay.css). The rule for a
// field's resting fill may weigh no more than the one for a field in use: a heavier one wins and the field stays grey.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const css = readFileSync(new URL('../src/overlay.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

/** A selector's weight: a hundred per class, one per element; `:where()` has none. */
function weight(selector: string): number {
  const counted = selector.replace(/:where\([^()]*\)/g, '');
  const classes = counted.match(/\.[\w-]+|\[[^\]]*\]|:focus-visible|:focus-within/g)?.length ?? 0;
  const elements = counted.replace(/\[[^\]]*\]|[.:][\w-]+/g, ' ').match(/[a-z]+/g)?.length ?? 0;
  return classes * 100 + elements;
}

/** The parts of the last `:is(…)` before a rule's body, split at its own commas. */
function parts(rule: string): string[] {
  const list = rule.slice(rule.lastIndexOf(' :is(') + 5, rule.lastIndexOf(')'));
  return list.split(/,(?![^(]*\))/).map((part) => part.trim());
}

test('a field’s resting fill weighs no more than its fill in use, so a field in use shows it', () => {
  const resting = /[^{}]*input\[type='search'\], input\[type='text'\], input:not\(\[type\]\), textarea[^{}]*(?=\{[^}]*--overlay-item-hover)/.exec(css)?.[0];
  assert.ok(resting && css.includes(':is(input, textarea):focus-visible'), 'both rules are there');
  const inUse = weight('input:focus-visible');
  for (const part of parts(resting)) assert.ok(weight(part) <= inUse, `${part} outweighs a field in use`);
});
