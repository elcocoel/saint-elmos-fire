// The person's arrangement, kept (store.ts) and driven by name (actions.ts layout.move, layout.reset, layout.arrange,
// layout.read's "arranged"; node-commands.ts for layout.show, layout.hide, layout.toggle, layout.resize on any node):
// kept per door and layout apart from the file, back after a reload, given back by reset and by the fixed key, and each
// agent's change undone by undo. A trading desk's layout (fixtures/trading.json) is the example.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';

import type { FrameSnap } from '../src/store.ts';

const require = createRequire(import.meta.url);
const { layoutActions } = require('../src/actions.ts') as typeof import('../src/actions.ts');
const { createLayoutStore, registerShippedLayout } = require('../src/store.ts') as typeof import('../src/store.ts');
const { allowFreeFloats, registerBlocks } = require('../src/schema.ts') as typeof import('../src/schema.ts');
const { resizeNode, showNode } = require('../src/node-commands.ts') as typeof import('../src/node-commands.ts');
const { nodeIn } = require('../src/arrange.ts') as typeof import('../src/arrange.ts');

const spec = (says: string) => ({ says, size: { weight: 1 }, props: {}, floats: false });
registerBlocks({ chart: spec('chart'), ticket: spec('ticket'), positions: spec('positions'), cli: spec('cli') }, 'Trading');
registerShippedLayout('trading', JSON.parse(fs.readFileSync(new URL('./fixtures/trading.json', import.meta.url), 'utf8')));

function memory() {
  const kept = new Map<string, string>();
  return { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => { kept.set(k, v); }, removeItem: (k: string) => { kept.delete(k); }, kept };
}
const noEngine = (async () => new Response('{}', { status: 404 })) as typeof fetch;
const make = (storage = memory()) => ({ storage, store: createLayoutStore({ door: 'trading', home: 'trading', label: 'Trading', storage, fetch: noEngine }) });
const sizeOf = (store: ReturnType<typeof make>['store'], id: string) => nodeIn(store.get().layout, id)?.node.size;
const kids = (store: ReturnType<typeof make>['store'], id: string) => (nodeIn(store.get().layout, id)!.node as { children: { id: string }[] }).children.map((c) => c.id).join(' ');

test('kept per door and layout, apart from the file: a reload draws the same; the file itself is untouched', () => {
  const { storage, store } = make();
  assert.deepEqual(store.get().edits, []);
  assert.equal(store.get().layout, store.get().file, 'no arrangement: the file as it is');
  const answer = store.edit([{ op: 'size', id: 'ticket', size: { px: 360 } }, { op: 'size', id: 'positions', size: { weight: 4 } }]);
  assert.deepEqual(answer, { ok: true, changed: true });
  assert.deepEqual(sizeOf(store, 'ticket'), { px: 360 });
  assert.deepEqual(nodeIn(store.get().file, 'ticket')!.node.size, { px: 300 }, 'the file says what it said');
  assert.ok(storage.kept.has('fire:layout-arranged:trading:trading'));
  // a reload: a new page, the same browser
  const again = createLayoutStore({ door: 'trading', home: 'trading', label: 'Trading', storage, fetch: noEngine });
  assert.deepEqual(nodeIn(again.get().layout, 'ticket')!.node.size, { px: 360 });
  assert.deepEqual(nodeIn(again.get().layout, 'positions')!.node.size, { weight: 4 });
  // another door keeps its own
  const fire = createLayoutStore({ door: 'fire', home: 'fire', label: 'Fire', storage, fetch: noEngine });
  assert.deepEqual(fire.get().edits, []);
});

test('an edit that can\'t be is refused whole; one that changes nothing changes nothing', () => {
  const { store } = make();
  const before = store.get();
  const refused = store.edit([{ op: 'size', id: 'ticket', size: { px: 320 } }, { op: 'move', id: 'desk', to: 'chart', where: 'left' }]);
  assert.equal(refused.ok, false);
  assert.equal(store.get(), before, 'all of them or none');
  assert.deepEqual(store.edit([{ op: 'size', id: 'ticket', size: { px: 300 } }]), { ok: true, changed: false });
  assert.deepEqual(store.get().edits, []);
});

test('the drawn layout stays the same object while nothing changes it, arrange mode included (the shell redraws less)', () => {
  const { store } = make();
  store.edit([{ op: 'close', id: 'cli' }]);
  const drawn = store.get().layout;
  store.setArranging(true);
  assert.equal(store.get().arranging, true);
  assert.equal(store.get().layout, drawn);
  store.setArranging(false);
  assert.equal(store.get().layout, drawn);
});

test('reset gives the file back; the fixed key gives the door\'s own layout back as its file draws it', () => {
  const { store } = make();
  store.edit([{ op: 'close', id: 'cli' }]);
  assert.equal(store.resetArrangement(), true);
  assert.deepEqual(store.get().edits, []);
  assert.equal(store.resetArrangement(), false, 'nothing to reset');
  store.edit([{ op: 'move', id: 'ticket', to: 'chart', where: 'left' }]);
  store.setArranging(true);
  assert.equal(store.backHome(), true);
  assert.deepEqual(store.get().edits, []);
  assert.equal(store.get().arranging, false);
  assert.equal(store.backHome(), false, 'already as the file says');
});

function door() {
  const { store, storage } = make();
  const undos: { label: string; frame: FrameSnap }[] = [];
  const actions = layoutActions({ store, label: 'Trading', view: () => ({}), remember: (label, frame) => undos.push({ label, frame }) });
  const run = async (name: string, args: Record<string, unknown> = {}) => (await actions.find((a) => a.name === name)!.run(args)) as { ok: boolean; code: string; message: string; result?: any };
  const undo = () => { const last = undos.pop()!; store.restore(last.frame); return last.label; };
  return { store, storage, run, undo, undos };
}

test('layout.move moves a block (by its id or its block); undo puts it back', async () => {
  const { store, run, undo } = door();
  const moved = await run('layout.move', { id: 'ticket', to: 'chart', where: 'left' });
  assert.ok(moved.ok, moved.message);
  assert.equal(moved.result.said, 'Ticket is to the left of Chart now.');
  assert.equal(kids(store, 'market'), 'ticket chart');
  const tabs = await run('layout.move', { id: 'cli', to: 'positions', where: 'tab' });
  assert.equal(tabs.result.said, 'Cli is a tab beside Positions now.');
  assert.equal(kids(store, 'positions-tabs'), 'positions cli');
  assert.equal(undo(), 'moving Cli');
  assert.equal(kids(store, 'below'), 'positions cli');
  assert.equal(undo(), 'moving Ticket');
  assert.equal(kids(store, 'market'), 'chart ticket');
  const refused = await run('layout.move', { id: 'desk', to: 'chart', where: 'left' });
  assert.equal(refused.ok, false);
  assert.match(refused.message, /chart is inside desk.*Nothing moved\./);
  assert.equal((await run('layout.move', { id: 'clock', to: 'chart', where: 'left' })).code, 'layout_node_unavailable');
  assert.equal((await run('layout.move', { id: 'cli', to: 'chart', where: 'inside' })).code, 'invalid_arguments');
});

test('layout.reset and layout.arrange; layout.read shows the arrangement with each size now and the file\'s', async () => {
  allowFreeFloats(true); // layout.arrange is a door's own: this one turns it on, as a free-arranging door does
  const { store, run, undo } = door();
  store.edit([{ op: 'size', id: 'ticket', size: { px: 340 } }, { op: 'close', id: 'cli' }]);
  const read = await run('layout.read');
  assert.equal(read.result.arranged.changed, true);
  assert.deepEqual(read.result.arranged.closed, [{ id: 'cli', block: 'cli', title: 'Cli' }]);
  const ticket = read.result.arranged.tree.children[0].children[2].children[0].children[1];
  assert.deepEqual([ticket.id, ticket.size, ticket.file], ['ticket', { px: 340 }, { px: 300 }]);
  assert.match(read.result.guide, /layout\.move \{id, to, where\}/);
  const reset = await run('layout.reset');
  assert.equal(reset.result.said, "Trading's window is back to its layout's sizes and places.");
  assert.deepEqual(store.get().edits, []);
  assert.equal(undo(), 'resetting the window');
  assert.equal(store.get().edits.length, 2, 'undo brings the arrangement back');
  assert.equal((await run('layout.arrange')).result.said, 'Arrange mode is on: drag a block onto another, or use its menu.');
  assert.equal(store.get().arranging, true);
  assert.equal((await run('layout.arrange', { on: false })).result.said, 'Arrange mode is off.');
});

test('show, hide, toggle and resize on any node (the frame\'s commands hand them here): closed, back, a tab, a size', () => {
  const { store } = make();
  const hid = showNode(store, 'layout.hide', 'cli');
  assert.equal(hid.answer.ok, true);
  assert.equal((hid.answer.result as { said: string }).said, 'Cli is closed; layout.show brings it back.');
  assert.deepEqual(hid.before, [], 'what undo puts back');
  assert.equal(nodeIn(store.get().layout, 'cli')!.node.hidden, true);
  assert.equal(showNode(store, 'layout.hide', 'cli').changed, false);
  assert.equal((showNode(store, 'layout.toggle', 'cli').answer.result as { said: string }).said, 'Cli is back.');
  store.edit([{ op: 'move', id: 'cli', to: 'positions', where: 'tab' }]);
  assert.equal((showNode(store, 'layout.show', 'positions').answer.result as { said: string }).said, 'Positions is the tab in front.');
  assert.equal((nodeIn(store.get().layout, 'positions-tabs')!.node as { active?: string }).active, 'positions');
  const sized = resizeNode(store, 'ticket', 280, undefined);
  assert.equal((sized.answer.result as { said: string }).said, 'Ticket is 280 px wide.');
  assert.equal((resizeNode(store, 'desk', undefined, 2).answer.result as { said: string }).said, 'Desk takes 2 shares of what is left.');
  assert.equal((resizeNode(store, 'ticket', undefined, undefined).answer.result as { said: string }).said, 'Ticket is back to its usual size.');
  assert.deepEqual(sizeOf(store, 'ticket'), { px: 300 });
  assert.equal(resizeNode(store, 'clock', 1, undefined).answer.code, 'layout_node_unavailable');
  assert.equal(resizeNode(store, 'root', 1, undefined).answer.ok, false);
  assert.equal(showNode(store, 'layout.hide', 'root').answer.ok, false);
});
