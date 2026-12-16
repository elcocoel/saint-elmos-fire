// Free arranging, where a door turns it on (schema.ts allowFreeFloats): a block floats free over the
// window at its own place and size, docks back, hides and comes back; wireframe mode draws every block as a box with its
// name and one line, and a block with no part yet (built: false) is that box always; the arrangement saves and exports as
// layout data; the commands (free-actions.ts) do all of it by name, with undo. Off, nothing of it exists: a free float is
// refused with the reason and the menus and bar are as they were. A trading desk's layout (fixtures/trading.json).
// Each test file runs in its own process, so the door's switch stays in this file.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { register } from 'node:module';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { applyEdit, closedBlocks, describe as describeTree, freeIn, nodeIn } from '../src/arrange.ts';
import { allowFreeFloats, checkLayout, lineOf, reasonLine, registerBlocks, type Layout } from '../src/schema.ts';
import { createLayoutStore, registerShippedLayout } from '../src/store.ts';
import type { Parts } from '../src/render.tsx';

register('data:text/javascript,' + encodeURIComponent(
  "export async function load(url, context, next) { return url.endsWith('.css') ? { format: 'module', source: 'export default {};', shortCircuit: true } : next(url, context); }",
));
const { LayoutView } = await import('../src/render.tsx');
const { partsFor } = await import('../src/free-view.tsx');
const { blockMenu } = await import('../src/arrange-view.tsx');
const { freeLayoutActions } = await import('../src/free-actions.ts');
const { showNode } = await import('../src/node-commands.ts');

const spec = (says: string, more: Record<string, unknown> = {}) => ({ says, size: { weight: 1 }, props: {}, floats: false, ...more });
registerBlocks({
  chart: spec('The chart: bars.', { line: 'Bars and levels.' }), ticket: spec('The ticket: one order.'), positions: spec('Positions.'), cli: spec('The command line.'),
  watchlist: spec('Coins followed.', { built: false, line: 'Coins followed.' }),
}, 'Trading');
const file = JSON.parse(fs.readFileSync(new URL('./fixtures/trading.json', import.meta.url), 'utf8'));
registerShippedLayout('trading', file);

const checked = (input: unknown): Layout => {
  const result = checkLayout(input);
  if (!result.ok) throw new Error(reasonLine(result));
  return result.layout;
};
const withFree = (float: Record<string, unknown>) => ({ ...file, floating: [float] });
const at = { x: 40, y: 50, w: 320, h: 200 };

function memory() {
  const kept = new Map<string, string>();
  return { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => { kept.set(k, v); }, removeItem: (k: string) => { kept.delete(k); }, kept };
}
/** The engine's layout files, in memory. */
function engine() {
  const files = new Map<string, string>();
  const fetch = (async (input: string, init?: RequestInit) => {
    const name = decodeURIComponent(String(input).split('/api/layouts/')[1]?.split(/[?/]/)[0] ?? '');
    if (init?.method === 'PUT') {
      files.set(name, String(init.body));
      return new Response(JSON.stringify({ ok: true, name, file: `/layouts/${name}.json`, version: `v${files.size}` }), { status: 200 });
    }
    const text = files.get(name);
    if (!text) return new Response('{}', { status: 404 });
    return new Response(JSON.stringify({ ok: true, name, file: `/layouts/${name}.json`, version: 'v1', text }), { status: 200 });
  }) as typeof fetch;
  return { files, fetch };
}
const make = () => {
  const { files, fetch } = engine();
  return { files, store: createLayoutStore({ door: 'trading', home: 'trading', label: 'Trading', storage: memory(), fetch }) };
};
const agent = { origin: 'agent' as const };

test('off (the default, as in Fire): a free float is refused with the reason, and the menus offer no Float', () => {
  allowFreeFloats(false);
  const answer = checkLayout(withFree({ id: 'chart-free', content: { block: 'chart' }, at }));
  assert.equal(answer.ok, false);
  assert.match(reasonLine(answer as Extract<typeof answer, { ok: false }>), /Free floating is off in Trading's window/);
  assert.equal(blockMenu(checked(file), 'chart').some((item) => item.command === 'layout.float'), false);
  const refused = applyEdit(checked(file), { op: 'float', id: 'chart', at });
  assert.equal(refused.ok, false, 'an edit that would float one is refused too');
  const parts: Parts = { chart: { render: () => <i data-part="chart" /> } };
  assert.equal(partsFor(parts, false).chart, parts.chart, 'out of wireframe mode the door\'s parts are its own');
});

test('on: a block floats free at its place, keeps its id, and docks back beside a block or into tabs', () => {
  allowFreeFloats(true);
  const floated = applyEdit(checked(file), { op: 'float', id: 'ticket', at });
  assert.ok(floated.ok, floated.ok ? '' : floated.reason);
  const layout = floated.layout;
  assert.equal(nodeIn(layout, 'ticket'), null, 'out of its place');
  assert.deepEqual(freeIn(layout, 'ticket')?.float.at, at);
  assert.equal(freeIn(layout, 'ticket')?.holder.id, 'root', 'over the whole window');
  assert.equal(nodeIn(layout, 'chart')?.parent?.id, 'desk', 'the row left with one child is tidied to it');
  const moved = applyEdit(layout, { op: 'float', id: 'ticket', at: { ...at, x: 400, w: 20 } });
  assert.ok(moved.ok);
  assert.deepEqual(freeIn(moved.layout, 'ticket')?.float.at, { ...at, x: 400, w: 120 }, 'held to the least size');
  const docked = applyEdit(moved.layout, { op: 'move', id: 'ticket', to: 'cli', where: 'tab' });
  assert.ok(docked.ok, docked.ok ? '' : docked.reason);
  assert.equal(freeIn(docked.layout, 'ticket'), null);
  assert.equal(nodeIn(docked.layout, 'ticket')?.parent?.type, 'stack', 'in tabs with the command line');
  const beside = applyEdit(moved.layout, { op: 'move', id: 'ticket', to: 'chart', where: 'right' });
  assert.ok(beside.ok);
  assert.equal(nodeIn(beside.layout, 'ticket')?.parent?.type, 'row');
  assert.equal(applyEdit(checked(file), { op: 'float', id: 'rail', at }).ok, false, 'the rail never floats');
  assert.equal(applyEdit(checked(file), { op: 'float', id: 'desk', at }).ok, false, 'only a block floats');
});

test('a free float hides and comes back where it floated; the hidden list names it; layout.read describes it', () => {
  allowFreeFloats(true);
  const layout = checked(withFree({ id: 'watch', title: 'Coins', content: { block: 'watchlist' }, at }));
  const hidden = applyEdit(layout, { op: 'close', id: 'watch' });
  assert.ok(hidden.ok);
  assert.deepEqual(closedBlocks(hidden.layout), [{ id: 'watch', block: 'watchlist', title: 'Coins' }]);
  const back = applyEdit(hidden.layout, { op: 'open', id: 'watch' });
  assert.ok(back.ok);
  assert.deepEqual(freeIn(back.layout, 'watch')?.float, { id: 'watch', title: 'Coins', content: { block: 'watchlist', props: {} }, at });
  assert.deepEqual(describeTree(layout, layout, new Map()).free, [{ id: 'watch', block: 'watchlist', title: 'Coins', at }]);
});

test('drawn: a free float is its own pane at its place over the window, with a head to drag and a corner to resize', () => {
  allowFreeFloats(true);
  const layout = checked(withFree({ id: 'watch', content: { block: 'watchlist' }, at }));
  const html = renderToStaticMarkup(<LayoutView layout={layout} parts={{ watchlist: { render: () => <i data-part="watchlist" /> } }} arrange={null} />);
  assert.match(html, /<section class="ml-free" data-layout-float="watch" data-free="" aria-label="Watchlist" style="left:min\(40px, max\(0px, calc\(100% - 320px\)\)\);top:min\(50px, max\(0px, calc\(100% - 200px\)\)\);width:min\(320px, 100%\);height:min\(200px, 100%\)">/);
  assert.match(html, /data-free-head="watch"/);
  assert.match(html, /data-free-corner="watch"/);
  assert.match(html, /<div class="ml-free-body"><i data-part="watchlist"><\/i><\/div>/, 'its part inside');
});

test('wireframe: every block a box with its name and one line; a candidate is marked not built, in or out of it', () => {
  allowFreeFloats(true);
  const { store } = make();
  assert.equal(lineOf('chart'), 'Bars and levels.');
  assert.equal(lineOf('ticket'), 'The ticket.', 'else the first sentence (or clause) of what it says');
  const parts: Parts = { chart: { render: () => <i data-part="chart" /> }, ticket: { render: () => <i data-part="ticket" /> } };
  assert.equal(store.edit([{ op: 'move', id: 'positions', to: 'chart', where: 'left' }]).ok, true);
  const real = renderToStaticMarkup(<LayoutView layout={store.get().layout} parts={parts} arrange={store} />);
  assert.match(real, /data-part="chart"/);
  assert.doesNotMatch(real, /ml-wire"/, 'off: the real parts');
  store.setArranging(true);
  store.setWireframe(true);
  const wire = renderToStaticMarkup(<LayoutView layout={store.get().layout} parts={parts} arrange={store} />);
  assert.doesNotMatch(wire, /data-part=/, 'no real part drawn');
  assert.match(wire, /<section class="ml-wire" data-wire-block="chart" data-wire-node="chart" aria-label="Chart"><span class="ml-wire-name">Chart<\/span><span class="ml-wire-line">Bars and levels\.<\/span><\/section>/);
  assert.match(wire, /data-wire-block="positions"/);
  assert.match(wire, /Wireframe/);
  store.setWireframe(false);
  const after = renderToStaticMarkup(<LayoutView layout={store.get().layout} parts={parts} arrange={store} />);
  assert.equal(after.indexOf('data-part="chart"') > -1, true, 'off again: the same arrangement with the real blocks');
  // a candidate placed in the window: its box, even with wireframe off
  const placed = checked({ ...file, children: [{ id: 'watchlist', type: 'block', content: { block: 'watchlist' } }, ...file.children] });
  const candidate = renderToStaticMarkup(<LayoutView layout={placed} parts={parts} arrange={null} />);
  assert.match(candidate, /data-wire-block="watchlist" data-wire-node="watchlist" data-built="no"[^>]*><span class="ml-wire-name">Watchlist<\/span><span class="ml-wire-line">Coins followed\.<\/span><span class="ml-wire-tag">not built<\/span>/);
});

test('the commands: float, move, dock, hide and show by name, each undone; wireframe on and off', async () => {
  allowFreeFloats(true);
  const { store } = make();
  const actions = Object.fromEntries(freeLayoutActions({ store, label: 'Trading' }).map((a) => [a.name, a]));
  assert.deepEqual(Object.keys(actions), ['layout.wireframe', 'layout.float', 'layout.dock', 'layout.save', 'layout.export']);
  const wire = await actions['layout.wireframe']!.run({}, agent);
  assert.equal(wire.ok, true);
  assert.equal(store.get().wireframe, true);
  assert.equal(store.get().arranging, true);
  const floated = await actions['layout.float']!.run({ id: 'ticket', x: 10, y: 20, w: 300, h: 240 }, agent);
  assert.equal(floated.ok, true, JSON.stringify(floated));
  assert.deepEqual(freeIn(store.get().layout, 'ticket')?.float.at, { x: 10, y: 20, w: 300, h: 240 });
  const moved = await actions['layout.float']!.run({ id: 'ticket', x: 90 }, agent);
  assert.equal(moved.ok, true);
  assert.deepEqual(freeIn(store.get().layout, 'ticket')?.float.at, { x: 90, y: 20, w: 300, h: 240 }, 'what is left out stays');
  const hid = showNode(store, 'layout.hide', 'ticket');
  assert.equal(hid.changed, true);
  assert.deepEqual(closedBlocks(store.get().layout).map((b) => b.id), ['ticket']);
  showNode(store, 'layout.show', 'ticket');
  assert.equal(freeIn(store.get().layout, 'ticket')?.float.hidden, undefined, 'back where it floated');
  const docked = await actions['layout.dock']!.run({ id: 'ticket', to: 'positions', where: 'below' }, agent);
  assert.equal(docked.ok, true, JSON.stringify(docked));
  assert.equal(nodeIn(store.get().layout, 'ticket')?.parent?.type, 'column');
  assert.equal((await actions['layout.dock']!.run({ id: 'ticket', to: 'chart', where: 'left' }, agent)).ok, false, 'only a free float docks');
  await actions['layout.wireframe']!.run({ on: false }, agent);
  assert.equal(store.get().wireframe, false);
  assert.equal(store.get().arranging, true, 'arrange mode stays until Done');
  store.setArranging(false);
  assert.equal(store.get().wireframe, false);
});

test('save writes the arrangement as layout data and shows it; export writes it and shows nothing new', async () => {
  allowFreeFloats(true);
  const { store, files } = make();
  const actions = Object.fromEntries(freeLayoutActions({ store, label: 'Trading' }).map((a) => [a.name, a]));
  store.edit([{ op: 'float', id: 'ticket', at }, { op: 'close', id: 'cli' }]);
  const exported = await actions['layout.export']!.run({}, agent);
  assert.equal(exported.ok, true, JSON.stringify(exported));
  assert.equal(store.get().name, 'trading', 'nothing new on screen');
  const out = JSON.parse(files.get('trading-export')!);
  assert.equal(out.cloned_from.name, 'trading');
  assert.deepEqual(out.floating, [{ id: 'ticket', content: { block: 'ticket', props: {} }, at }]);
  assert.ok(checkLayout(out).ok, 'the same shape as a shipped layout');
  const saved = await actions['layout.save']!.run({}, agent);
  assert.equal(saved.ok, true, JSON.stringify(saved));
  assert.equal(store.get().name, 'trading-mine');
  assert.equal(store.get().source, 'personal');
  assert.deepEqual(store.get().edits, [], 'its edits are in the file now');
  assert.deepEqual(freeIn(store.get().layout, 'ticket')?.float.at, at);
  assert.equal(nodeIn(store.get().layout, 'cli')?.node.hidden, true);
  assert.equal(JSON.parse(files.get('trading-mine')!).cloned_from.name, 'trading');
  const again = await actions['layout.save']!.run({}, agent);
  assert.equal(again.ok, true);
  assert.equal(store.get().name, 'trading-mine', 'a personal layout saves to its own file');
  const refused = await actions['layout.save']!.run({ as: 'trading' }, agent);
  assert.equal(refused.ok, false, 'a shipped name is never written');
});
