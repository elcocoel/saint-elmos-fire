import assert from 'node:assert/strict';
import test from 'node:test';
import { keepMenuWhole, liftToFit } from '../src/menu-whole.ts';

type Box = { top: number; bottom: number };
function node(box: Box, overflowY: string, parent: unknown = null) {
  return { overflowY, parentElement: parent, style: { translate: 'stale' }, getBoundingClientRect: () => box };
}
const view = (innerHeight: number) => ({ innerHeight, getComputedStyle: (element: Element) => ({ overflowY: (element as unknown as { overflowY: string }).overflowY }) as CSSStyleDeclaration });

test('a menu with room below it stays where it opened', () => {
  assert.equal(liftToFit({ top: 300, bottom: 600 }, { top: 270, bottom: 296 }, 100, 839), 0);
  const list = node({ top: 100, bottom: 839 }, 'auto');
  const menu = node({ top: 300, bottom: 600 }, 'visible', node({ top: 270, bottom: 296 }, 'visible', list));
  keepMenuWhole(menu as unknown as HTMLElement, view(900));
  assert.equal(menu.style.translate, '');
});

test('a menu the list would cut opens above its row, the same gap away', () => {
  // The Mac at 1440 by 900: a row near the end of a long list, its menu 326 px tall, the list from 120 to 839.
  const list = node({ top: 120, bottom: 839 }, 'auto', node({ top: 0, bottom: 900 }, 'hidden'));
  const menu = node({ top: 803, bottom: 1129 }, 'visible', node({ top: 777, bottom: 799 }, 'visible', list));
  keepMenuWhole(menu as unknown as HTMLElement, view(900));
  assert.equal(menu.style.translate, '0 -356px');
  assert.equal(1129 - 356, 777 - 4, 'its lower edge 4 px above what it hangs under, as its upper edge was 4 px below');
});

test('with no room above either, it moves up by what lies past the lower edge and keeps 8 px from it', () => {
  const list = node({ top: 600, bottom: 839 }, 'auto');
  const menu = node({ top: 803, bottom: 1003 }, 'visible', node({ top: 777, bottom: 799 }, 'visible', list));
  keepMenuWhole(menu as unknown as HTMLElement, view(900));
  assert.equal(menu.style.translate, '0 -172px');
  assert.equal(1003 - 172, 839 - 8);
});

test('with no list around it, the window\'s lower edge is the one that counts', () => {
  const menu = node({ top: 700, bottom: 1000 }, 'visible', node({ top: 674, bottom: 696 }, 'visible', node({ top: 0, bottom: 2000 }, 'visible')));
  keepMenuWhole(menu as unknown as HTMLElement, view(900));
  assert.equal(menu.style.translate, '0 -330px');
});

test('a menu taller than the room goes no higher than the upper edge', () => {
  assert.equal(liftToFit({ top: 400, bottom: 900 }, { top: 370, bottom: 396 }, 300, 600), 92);
  assert.equal(liftToFit({ top: 305, bottom: 900 }, { top: 275, bottom: 301 }, 300, 600), 0);
});

test('a workspace\'s menu is kept whole when it opens, by the dots, a right click or a held finger alike', async () => {
  const { readFileSync } = await import('node:fs');
  const pieces = readFileSync(new URL('../../chat-lifecycle/src/PanelPieces.tsx', import.meta.url), 'utf8');
  assert.match(pieces, /useLayoutEffect\(\(\) => \{ if \(open && menu\.current\) keepMenuWhole\(menu\.current\); \}, \[open\]\);/);
  assert.match(pieces, /className="fm-ws-menu fm-has-corner-close" role="menu" ref=\{menu\}/);
});

test('a commit\'s menu is kept whole when it opens, by the dots, a right click or a held finger alike', async () => {
  const { readFileSync } = await import('node:fs');
  const history = readFileSync(new URL('../../side-pane/src/ChangeHistory.tsx', import.meta.url), 'utf8');
  assert.match(history, /useLayoutEffect\(\(\) => \{ if \(menu && popover\.current\) keepMenuWhole\(popover\.current\); \}, \[menu\]\);/);
  assert.match(history, /aria-label="Commit actions" ref=\{popover\}>/);
});

test('a changed file\'s menu is kept whole when it opens', async () => {
  const { readFileSync } = await import('node:fs');
  const changes = readFileSync(new URL('../../side-pane/src/ChangesAndDiffView.tsx', import.meta.url), 'utf8');
  assert.match(changes, /useLayoutEffect\(\(\) => \{ if \(menu && popover\.current\) keepMenuWhole\(popover\.current\); \}, \[menu\]\);/);
  assert.match(changes, /className="fm-changes-popover" role="group" aria-label=\{label\} ref=\{popover\}>/);
});
