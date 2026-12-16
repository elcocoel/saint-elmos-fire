// Every split resizes (render.tsx, sash.tsx): each boundary between two children of a row or column that can both
// change size gets a sash, the panel's own look (.fm-sash) on the first child's cell; Fire's own layout gets none (its
// splits are the panel's own edge and the rail and usage strip, which size themselves), so Fire draws as before. A
// stack with two blocks shown draws its tabs; arrange mode frames each block and draws the bar.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { register } from 'node:module';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { registerBlocks, type Layout } from '../src/schema.ts';

register('data:text/javascript,' + encodeURIComponent(
  "export async function load(url, context, next) { return url.endsWith('.css') ? { format: 'module', source: 'export default {};', shortCircuit: true } : next(url, context); }",
));
const { LayoutView } = await import('../src/render.tsx');
const { createLayoutStore, registerShippedLayout, shippedLayout } = await import('../src/store.ts');
type Parts = import('../src/render.tsx').Parts;

const spec = (says: string) => ({ says, size: { weight: 1 }, props: {}, floats: false });
registerBlocks({ chart: spec('chart'), ticket: spec('ticket'), positions: spec('positions'), cli: spec('cli') }, 'Trading');
registerShippedLayout('trading', JSON.parse(fs.readFileSync(new URL('./fixtures/trading.json', import.meta.url), 'utf8')));

const parts: Parts = {
  rail: { own: (slot) => (slot.axis === 'row' ? 'var(--size-rail)' : null), render: () => <nav data-part="rail" /> },
  panel: { track: (slot) => (slot.axis === 'row' ? 'var(--fm-panel-track)' : null), sash: () => <span data-panel-sash="" />, render: () => <aside data-part="panel" /> },
  panes: { render: () => <main data-part="panes" /> },
  usage: { own: () => 'auto', render: () => <footer data-part="usage" /> },
  chart: { render: () => <div data-part="chart" /> },
  ticket: { render: () => <div data-part="ticket" /> },
  positions: { render: () => <div data-part="positions" /> },
  cli: { render: () => <div data-part="cli" /> },
};
const storage = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); }, removeItem: (k: string) => { m.delete(k); } }; };
const make = (door: string, home: string) => createLayoutStore({ door, home, label: door, storage: storage(), fetch: (async () => new Response('{}', { status: 404 })) as typeof fetch });
const draw = (layout: Layout, store: ReturnType<typeof make> | null) => renderToStaticMarkup(<LayoutView layout={layout} parts={parts} arrange={store} />);
const sashes = (html: string) => [...html.matchAll(/data-layout-sash="([^"]+)"/g)].map((m) => m[1]);

test('A trading desk: a sash at every split the two sides can change: desk|panes, market|below, chart|ticket, positions|cli', () => {
  const store = make('trading', 'trading');
  const html = draw(store.get().layout, store);
  assert.deepEqual(sashes(html).sort(), ['chart ticket', 'desk panes', 'market below', 'positions cli']);
  assert.match(html, /<span class="fm-sash" role="separator" tabindex="0" aria-orientation="vertical" aria-label="Resize Chart and Ticket" title="Drag to resize; double-click for the usual sizes" data-sash-axis="row" data-sash-side="start" data-sash-size="split" data-layout-sash="chart ticket" style="grid-column:1 \/ span 1;grid-row:1 \/ -1"><span class="fm-sash-line"><\/span><\/span>/);
  assert.match(html, /aria-orientation="horizontal" aria-label="Resize Market and Below"[^>]*data-sash-axis="column"[^>]*style="grid-column:1 \/ -1;grid-row:1 \/ span 1"/);
  assert.match(html, /<span data-panel-sash=""><\/span>/, 'the panel keeps its own edge');
});

test('resizable false takes a row\'s sashes away; a closed block takes its sash with it', () => {
  const store = make('trading', 'trading');
  store.edit([{ op: 'close', id: 'ticket' }]);
  assert.deepEqual(sashes(draw(store.get().layout, store)).sort(), ['desk panes', 'market below', 'positions cli']);
  const fixed = JSON.parse(JSON.stringify(store.get().file));
  fixed.children[0].children[2].children[1].resizable = false;
  registerShippedLayout('trading-fixed', fixed);
  const other = make('trading-fixed', 'trading-fixed');
  assert.deepEqual(sashes(draw(other.get().layout, other)).sort(), ['chart ticket', 'desk panes', 'market below']);
});

test('Fire\'s own layout: no split sash (the panel\'s edge is its own; the rail and the usage strip size themselves)', () => {
  const store = make('fire', 'fire');
  const withStore = draw(store.get().layout, store);
  assert.deepEqual(sashes(withStore), []);
  assert.equal(withStore, draw(shippedLayout('fire')!, null), 'the same markup as without an arrangement');
});

test('no arranger, or one drawing another layout: no split sash (nothing could keep it)', () => {
  const store = make('trading', 'trading');
  assert.deepEqual(sashes(draw(store.get().layout, null)), []);
  assert.deepEqual(sashes(draw(store.get().file, make('fire', 'fire'))), []);
});

test('a stack with two blocks shown draws its tabs over the one in front; each tab runs layout.show', () => {
  const store = make('trading', 'trading');
  store.edit([{ op: 'move', id: 'cli', to: 'positions', where: 'tab' }]);
  const html = draw(store.get().layout, store);
  assert.match(html, /data-layout-node="positions-tabs" data-layout-axis="stack" style="display:grid;grid-template-columns:minmax\(0, 1fr\);grid-template-rows:auto minmax\(0, 1fr\)/);
  assert.match(html, /<div class="ml-tabs" role="tablist" aria-label="Positions tabs" data-layout-tabs="positions-tabs"><button type="button" role="tab" class="ml-tab" aria-selected="false" data-layout-tab="positions" data-command="layout.show">Positions<\/button><button type="button" role="tab" class="ml-tab" aria-selected="true" data-layout-tab="cli" data-command="layout.show">Cli<\/button><\/div><div data-part="cli"><\/div>/);
  assert.doesNotMatch(html, /data-part="positions"/);
});

test('arrange mode: each block framed (its name, menu, close), the bar with what is closed, Reset and Done', () => {
  const store = make('trading', 'trading');
  store.edit([{ op: 'close', id: 'cli' }]);
  store.setArranging(true);
  const html = draw(store.get().layout, store);
  const framed = [...html.matchAll(/class="ml-arrange-block" data-arrange-node="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(framed.sort(), ['chart', 'panel', 'panes', 'positions', 'rail', 'ticket', 'usage']);
  assert.match(html, /data-arrange-node="ticket" style="grid-column:2 \/ span 1;grid-row:1 \/ -1" aria-label="Ticket"><div class="ml-arrange-head"><span class="ml-arrange-title">Ticket<\/span>/);
  assert.match(html, /<div class="fm-overlay ml-arrange-bar" role="toolbar" aria-label="Arrange the window">/);
  assert.match(html, /data-arrange-open="cli" data-command="layout.show">.*Cli<\/button>/);
  assert.match(html, /data-command="layout.reset">Reset<\/button>/);
  assert.match(html, /data-command="layout.arrange">Done<\/button>/);
  store.setArranging(false);
  assert.doesNotMatch(draw(store.get().layout, store), /ml-arrange/);
});
