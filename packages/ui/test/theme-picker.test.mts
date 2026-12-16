// fire tests: the theme picker's groups and where its keys go (packages/ui/src/ThemePicker.tsx). Forty themes in a window:
// apps/fire/tests/e2e/plain_setup_e2e.mjs.
import assert from 'node:assert/strict';
import { register } from 'node:module';
import test from 'node:test';

register('data:text/javascript,' + encodeURIComponent("export async function load(url, context, next) { return url.endsWith('.css') ? { format: 'module', source: 'export default {};', shortCircuit: true } : next(url, context); }"), import.meta.url);
const { groupThemes, nextTile, pickerThemes } = await import('../src/ThemePicker.tsx');

test('a theme stands under its group, else under Fire’s or the person’s own: Fire, Classics, the person’s groups, Yours', () => {
  const groups = groupThemes([{ id: 'a', name: 'A' }, { id: 'b', name: 'B', own: true, group: 'Sea' }, { id: 'c', name: 'C', own: true }, { id: 'd', name: 'D', own: true, group: ' Sea ' }, { id: 'e', name: 'E' }]);
  assert.deepEqual(groups.map((group) => [group.label, group.themes.map((theme) => theme.id).join('')]), [['Fire', 'ae'], ['Sea', 'bd'], ['Yours', 'c']]);
  const mixed = groupThemes([{ id: 'a', name: 'A', own: true }, { id: 'b', name: 'B', own: true, group: 'Sea' }, { id: 'c', name: 'C', own: true, group: 'Classics' }, { id: 'd', name: 'D', group: 'Classics' }, { id: 'e', name: 'E' }]);
  assert.deepEqual(mixed.map((group) => [group.label, group.themes.map((theme) => theme.id).join('')]), [['Fire', 'e'], ['Classics', 'd'], ['Sea', 'b'], ['Yours', 'ac']]);
});

test('the made themes that come with the app are Fire’s; the person’s own stand in a group of their own', () => {
  const themes = pickerThemes([{ id: 'a', name: 'A' }, { id: 'b', name: 'B', made: true, shipped: true }, { id: 'c', name: 'C', made: true }]);
  assert.deepEqual(groupThemes(themes).map((group) => [group.label, group.themes.map((theme) => theme.id).join('')]), [['Fire', 'ab'], ['Yours', 'c']]);
});

test('the arrows move along the order and between rows, across groups and rows of any height', () => {
  // Three columns: a row of three, a row of one, then another group's row of two, taller.
  const at = (left: number, top: number, height = 30) => ({ left, top, width: 90, height });
  const boxes = [at(0, 0), at(100, 0), at(200, 0), at(0, 40), at(0, 120, 60), at(100, 120, 60)];
  assert.equal(nextTile(boxes, 0, 'ArrowRight'), 1);
  assert.equal(nextTile(boxes, 2, 'ArrowRight'), 3);
  assert.equal(nextTile(boxes, 5, 'ArrowRight'), -1);
  assert.equal(nextTile(boxes, 0, 'ArrowLeft'), -1);
  assert.equal(nextTile(boxes, 2, 'ArrowDown'), 3, 'the nearest row, and what there is on it');
  assert.equal(nextTile(boxes, 3, 'ArrowDown'), 4);
  assert.equal(nextTile(boxes, 5, 'ArrowUp'), 3);
  assert.equal(nextTile(boxes, 1, 'ArrowUp'), -1);
  assert.equal(nextTile(boxes, 3, 'Home'), 0);
  assert.equal(nextTile(boxes, 3, 'End'), 5);
  assert.equal(nextTile(boxes, 3, 'a'), -1);
});
