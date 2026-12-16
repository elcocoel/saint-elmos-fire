// The phone sheet follows the finger without restyling the window: its offset was an
// inherited variable on the shell, so every move restyled every element (the divider-drag pattern).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { register } from 'node:module';
register('data:text/javascript,' + encodeURIComponent(
  "export async function load(url, context, next) { return url.endsWith('.css') ? { format: 'module', source: 'export default {};', shortCircuit: true } : next(url, context); }"));

const { sheetDrag } = await import('../src/CompanionShell.tsx');

function el() {
  const props = new Map<string, string>(); const attrs = new Map<string, string>(); let attrWrites = 0;
  return {
    props, attrs, get attrWrites() { return attrWrites; },
    style: { setProperty: (k: string, v: string) => props.set(k, v), removeProperty: (k: string) => props.delete(k) },
    setAttribute: (k: string, v: string) => { attrWrites++; attrs.set(k, v); }, removeAttribute: (k: string) => attrs.delete(k),
    hasAttribute: (k: string) => attrs.has(k),
  };
}

test('a move writes the offset on the rail and the panel only, and marks the shell once', () => {
  const rail = el(), panel = el(), shell = el();
  let asked = '';
  Object.assign(shell, { querySelectorAll: (sel: string) => { asked = sel; return [rail, panel]; } });
  for (const px of [-4, -10, -30]) sheetDrag(shell as never, px);
  assert.equal(asked, ':scope .fm-rail, :scope .fm-sidebar');
  assert.equal(rail.props.get('--fm-sheet-drag'), '-30px');
  assert.equal(panel.props.get('--fm-sheet-drag'), '-30px');
  assert.equal(shell.props.size, 0, 'nothing written on the shell');
  assert.equal(shell.attrWrites, 1, 'the shell is marked once per drag');
  sheetDrag(shell as never, null);
  assert.equal(rail.props.size + panel.props.size, 0);
  assert.equal(shell.hasAttribute('data-sheet-dragging'), false);
});

test('the offset is not inherited, and only the rail and the panel read it', () => {
  const css = readFileSync(new URL('../src/shell.css', import.meta.url), 'utf8');
  assert.match(css, /@property --fm-sheet-drag \{ syntax: '\*'; inherits: false; \}/);
  const readers = css.split('}').filter((rule) => rule.includes('var(--fm-sheet-drag'));
  assert.equal(readers.length, 1);
  assert.match(readers[0]!, /\.fm-rail,\s*\n?\s*:root\[data-phone\] \.fm-shell\[data-sheet='open'\] \.fm-sidebar \{/);
});
