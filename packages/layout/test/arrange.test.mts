// The person's arrangement (arrange.ts): sizes, closed blocks, moves and tabs as a short list of edits replayed over the
// file, each checked as the file is; the sash's arithmetic (sash.tsx); where a drop lands (arrange-view.tsx).
// A trading desk's layout is the example (fixtures/trading.json): a door's own blocks in rows and columns, the case every split resizes in.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { register } from 'node:module';
import test from 'node:test';

import { addEdits, applyEdit, applyEdits, checkEdits, closedBlocks, describe, MAX_EDITS, resolveNode, type Edit } from '../src/arrange.ts';
import { checkLayout, registerBlocks, type Layout, type LayoutNode } from '../src/schema.ts';

register('data:text/javascript,' + encodeURIComponent(
  "export async function load(url, context, next) { return url.endsWith('.css') ? { format: 'module', source: 'export default {};', shortCircuit: true } : next(url, context); }",
));
const { clampDelta, splitEdits, trackLengths } = await import('../src/sash.tsx');
const { blockMenu, dropZone } = await import('../src/arrange-view.tsx');

const spec = (says: string) => ({ says, size: { weight: 1 }, props: {}, floats: false });
registerBlocks({ chart: spec('chart'), ticket: spec('ticket'), positions: spec('positions'), cli: spec('cli') }, 'Trading');
const file = (() => {
  const checked = checkLayout(JSON.parse(fs.readFileSync(new URL('./fixtures/trading.json', import.meta.url), 'utf8')));
  if (!checked.ok) throw new Error(checked.reason);
  return checked.layout;
})();

function node(layout: Layout, id: string): LayoutNode | null {
  const walk = (n: LayoutNode): LayoutNode | null => {
    if (n.id === id) return n;
    if (n.type === 'block') return null;
    for (const c of n.children) { const f = walk(c); if (f) return f; }
    return null;
  };
  return walk(layout);
}
const kids = (layout: Layout, id: string) => (node(layout, id) as { children: LayoutNode[] }).children.map((c) => c.id).join(' ');
function apply(layout: Layout, ...edits: Edit[]): Layout {
  let out = layout;
  for (const edit of edits) {
    const applied = applyEdit(out, edit, file);
    assert.ok(applied.ok, applied.ok ? '' : applied.reason);
    out = applied.layout;
  }
  return out;
}

test('a size: px or weight on any node, held to its min and max; null gives the file\'s back', () => {
  let l = apply(file, { op: 'size', id: 'ticket', size: { px: 360 } }, { op: 'size', id: 'desk', size: { weight: 2.5 } });
  assert.deepEqual(node(l, 'ticket')!.size, { px: 360 });
  assert.deepEqual(node(l, 'desk')!.size, { weight: 2.5 });
  l = apply(l, { op: 'size', id: 'ticket', size: null });
  assert.deepEqual(node(l, 'ticket')!.size, { px: 300 }, 'the file\'s size again');
  const bounded = checkLayout({ id: 'root', type: 'row', children: [{ id: 'a', type: 'block', size: { px: 200 }, min: 100, max: 300, content: { block: 'chart' } }, { id: 'b', type: 'block', content: { block: 'cli' } }] });
  assert.ok(bounded.ok);
  const over = applyEdit(bounded.layout, { op: 'size', id: 'a', size: { px: 400 } });
  assert.equal(over.ok, false);
  assert.match((over as { reason: string }).reason, /at most 300 px/);
  const gone = applyEdit(file, { op: 'size', id: 'nowhere', size: { px: 1 } });
  assert.deepEqual(gone, { ok: false, code: 'layout_node_unavailable', reason: 'No node is called “nowhere” in this layout.' });
});

test('close and open: a closed block takes no track and is listed to bring back, where it was', () => {
  const closed = apply(file, { op: 'close', id: 'ticket' });
  assert.equal(node(closed, 'ticket')!.hidden, true);
  assert.deepEqual(closedBlocks(closed), [{ id: 'ticket', block: 'ticket', title: 'Ticket' }]);
  const back = apply(closed, { op: 'open', id: 'ticket' });
  assert.equal(node(back, 'ticket')!.hidden, undefined);
  assert.equal(kids(back, 'market'), 'chart ticket', 'back in its place');
  assert.equal(applyEdit(file, { op: 'close', id: 'root' }).ok, false, 'the root stays');
});

test('a move beside a node whose row runs its way joins that row; across, a new column takes both', () => {
  // the ticket left of the chart: the same row
  const left = apply(file, { op: 'move', id: 'ticket', to: 'chart', where: 'left' });
  assert.equal(kids(left, 'market'), 'ticket chart');
  assert.deepEqual(node(left, 'ticket')!.size, { px: 300 }, 'the same way: its size kept');
  // the cli above the chart: the market row gives way to a new column around the chart; below keeps positions alone,
  // so it gives way to positions (with below's size)
  const above = apply(file, { op: 'move', id: 'cli', to: 'chart', where: 'above' });
  assert.equal(kids(above, 'desk'), 'market positions');
  assert.equal(kids(above, 'market'), 'chart-column ticket');
  assert.equal(kids(above, 'chart-column'), 'cli chart');
  assert.deepEqual(node(above, 'chart-column')!.size, { weight: 1 }, 'the new column takes the chart\'s place and size');
  assert.equal(node(above, 'cli')!.size, undefined, 'across: its size is the usual again');
  assert.deepEqual(node(above, 'positions')!.size, { weight: 2 }, 'a row of one gives way to its child, with its size');
  assert.equal(checkLayout(above).ok, true);
});

test('tab: two blocks become one stack\'s tabs, the moved one in front; a tab joins a stack already there', () => {
  const tabs = apply(file, { op: 'move', id: 'cli', to: 'positions', where: 'tab' });
  const stack = node(tabs, 'positions-tabs') as Extract<LayoutNode, { type: 'stack' }>;
  assert.equal(stack.type, 'stack');
  assert.equal(stack.active, 'cli');
  assert.equal(kids(tabs, 'positions-tabs'), 'positions cli');
  assert.deepEqual(stack.size, { weight: 2 }, 'the stack takes the place below had');
  const three = apply(tabs, { op: 'move', id: 'ticket', to: 'cli', where: 'tab' });
  assert.equal(kids(three, 'positions-tabs'), 'positions cli ticket');
  const front = apply(three, { op: 'tab', id: 'positions' });
  assert.equal((node(front, 'positions-tabs') as { active?: string }).active, 'positions');
  // out of the tabs: after the stack
  const out = apply(front, { op: 'move', id: 'cli', to: 'positions-tabs', where: 'after' });
  assert.equal(kids(out, 'positions-tabs'), 'positions ticket');
});

test('a move that can\'t be is refused with the reason, and nothing changes', () => {
  const inside = applyEdit(file, { op: 'move', id: 'desk', to: 'chart', where: 'left' });
  assert.equal(inside.ok, false);
  assert.match((inside as { reason: string }).reason, /chart is inside desk/);
  assert.equal(applyEdit(file, { op: 'move', id: 'chart', to: 'chart', where: 'left' }).ok, false);
  assert.match((applyEdit(file, { op: 'move', id: 'chart', to: 'root', where: 'left' }) as { reason: string }).reason, /root is a column/);
  const end = apply(file, { op: 'move', id: 'chart', to: 'root', where: 'below' });
  assert.equal(kids(end, 'root'), 'frame usage chart', 'below the root column: its last child');
});

test('the list: replayed over the file, edits that no longer apply are forgotten; sizes fold; close then open cancel', () => {
  const { layout, kept } = applyEdits(file, [
    { op: 'size', id: 'ticket', size: { px: 320 } },
    { op: 'size', id: 'gone', size: { px: 10 } },
    { op: 'close', id: 'cli' },
  ]);
  assert.deepEqual(kept.map((e) => e.id), ['ticket', 'cli']);
  assert.deepEqual(node(layout, 'ticket')!.size, { px: 320 });
  const folded = addEdits(kept, [{ op: 'size', id: 'ticket', size: { px: 340 } }, { op: 'open', id: 'cli' }]);
  assert.deepEqual(folded, [{ op: 'size', id: 'ticket', size: { px: 340 } }]);
  const moved = addEdits([{ op: 'size', id: 'ticket', size: { px: 1 } }, { op: 'move', id: 'ticket', to: 'chart', where: 'left' }], [{ op: 'size', id: 'ticket', size: { px: 2 } }]);
  assert.equal(moved.length, 3, 'a move in between keeps both sizes in order');
  const many = addEdits([], Array.from({ length: MAX_EDITS + 5 }, (_, i) => ({ op: 'move' as const, id: 'cli', to: i % 2 ? 'positions' : 'chart', where: 'left' as const })));
  assert.equal(many.length, MAX_EDITS);
});

test('edits read back from storage: known shapes only', () => {
  assert.deepEqual(checkEdits([
    { op: 'size', id: 'ticket', size: { px: 300 } }, { op: 'size', id: 'desk', size: { weight: 2 } }, { op: 'size', id: 'x', size: null },
    { op: 'move', id: 'a', to: 'b', where: 'tab' }, { op: 'close', id: 'c' }, { op: 'open', id: 'c' }, { op: 'tab', id: 'd' },
    { op: 'size', id: 'ticket', size: { px: -1 } }, { op: 'move', id: 'a', to: 'b', where: 'inside' }, { op: 'run', id: 'a' },
    { op: 'close', id: 'Not An Id' }, 'text', null,
  ]), [
    { op: 'size', id: 'ticket', size: { px: 300 } }, { op: 'size', id: 'desk', size: { weight: 2 } }, { op: 'size', id: 'x', size: null },
    { op: 'move', id: 'a', to: 'b', where: 'tab' }, { op: 'close', id: 'c' }, { op: 'open', id: 'c' }, { op: 'tab', id: 'd' },
  ]);
  assert.deepEqual(checkEdits({ op: 'close' }), []);
});

test('describe: each node\'s size now and the file\'s, its px on screen; a block named by its block finds its node', () => {
  const l = apply(file, { op: 'size', id: 'ticket', size: { px: 360 } }, { op: 'close', id: 'cli' });
  const tree = describe(l, file, new Map([['ticket', 360], ['chart', 700]]));
  const market = tree.children![0]!.children![2]!.children![0]!;
  assert.equal(market.id, 'market');
  assert.deepEqual(market.children![1], { id: 'ticket', type: 'block', block: 'ticket', size: { px: 360 }, file: { px: 300 }, px: 360 });
  assert.deepEqual(tree.children![0]!.children![0], { id: 'rail', type: 'block', block: 'rail', size: 'own', file: 'own' });
  const cli = tree.children![0]!.children![2]!.children![1]!.children![1]!;
  assert.equal(cli.closed, true);
  assert.equal(resolveNode(l, 'ticket'), 'ticket');
  const named = checkLayout({ id: 'root', type: 'row', children: [{ id: 'left', type: 'block', content: { block: 'chart' } }] });
  assert.ok(named.ok);
  assert.equal(resolveNode(named.layout, 'chart'), 'left');
  assert.equal(resolveNode(named.layout, 'nowhere'), null);
});

test('the sash: two px trade px; px beside weight takes the px; two weights keep their sum; min, max and a floor bound it', () => {
  const ticket = node(file, 'ticket')!;
  const chart = node(file, 'chart')!;
  const positions = node(file, 'positions')!;
  const cli = node(file, 'cli')!;
  assert.deepEqual(splitEdits(chart, ticket, 760, 240), [{ op: 'size', id: 'ticket', size: { px: 240 } }]);
  assert.deepEqual(splitEdits(positions, cli, 500, 500), [{ op: 'size', id: 'positions', size: { weight: 2.5 } }, { op: 'size', id: 'cli', size: { weight: 2.5 } }]);
  const a = { id: 'a', type: 'block', size: { px: 100 }, content: { block: 'chart', props: {} } } as LayoutNode;
  const b = { id: 'b', type: 'block', size: { px: 200 }, content: { block: 'cli', props: {} } } as LayoutNode;
  assert.deepEqual(splitEdits(a, b, 150, 150), [{ op: 'size', id: 'a', size: { px: 150 } }, { op: 'size', id: 'b', size: { px: 150 } }]);
  // bounds: a's min 80 and b's max 260; no min: the floor (one control), unless the side is already smaller
  const bounded = { ...a, min: 80 } as LayoutNode;
  const capped = { ...b, max: 260 } as LayoutNode;
  assert.equal(clampDelta(-50, 100, 200, bounded, capped, 32), -20, 'a stops at its min');
  assert.equal(clampDelta(-500, 100, 200, a, b, 32), -68, 'a stops at the floor (one control)');
  assert.equal(clampDelta(-500, 100, 200, a, capped, 32), -60, 'b stops at its max (260) first');
  assert.equal(clampDelta(500, 100, 200, a, b, 32), 168, 'b stops at the floor');
  assert.equal(clampDelta(5, 100, 200, a, b, 32), 5);
  assert.deepEqual(trackLengths('120px 300.5px 80px'), [120, 300.5, 80]);
  assert.equal(trackLengths('minmax(0px, 1fr) 20px'), null);
});

test('a drop: a block\'s middle is a tab with it, else its nearest edge', () => {
  assert.equal(dropZone(0.5, 0.5), 'tab');
  assert.equal(dropZone(0.1, 0.5), 'left');
  assert.equal(dropZone(0.95, 0.4), 'right');
  assert.equal(dropZone(0.5, 0.05), 'above');
  assert.equal(dropZone(0.6, 0.9), 'below');
});

test('a block\'s menu: its neighbours\' places, a tab with either, out of its tabs, close; each a command by name', () => {
  assert.deepEqual(blockMenu(file, 'ticket'), [
    { label: 'Move left', command: 'layout.move', args: { id: 'ticket', to: 'chart', where: 'before' } },
    { label: 'Tab with Chart', command: 'layout.move', args: { id: 'ticket', to: 'chart', where: 'tab' } },
    { label: 'Close', command: 'layout.hide', args: { id: 'ticket' } },
  ]);
  assert.deepEqual(blockMenu(file, 'market').map((i) => i.label), ['Move down', 'Tab with Below', 'Close']);
  const tabs = apply(file, { op: 'move', id: 'cli', to: 'positions', where: 'tab' });
  assert.deepEqual(blockMenu(tabs, 'cli'), [
    { label: 'Out of the tabs', command: 'layout.move', args: { id: 'cli', to: 'positions-tabs', where: 'after' } },
    { label: 'Close', command: 'layout.hide', args: { id: 'cli' } },
  ]);
});
