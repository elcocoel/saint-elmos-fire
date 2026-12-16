// The renderer: rows and columns are CSS grids whose tracks come from the file; blocks are
// the door's own parts, drawn as themselves (no wrapper). fire.json must give exactly the tracks Fire's frame had:
// rail var(--size-rail) | panel (the person's width) | panes minmax(0, 1fr), the usage strip an auto row below.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { register } from 'node:module';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { checkLayout, type Layout } from '../src/schema.ts';
import type { Parts, RootProps } from '../src/render.tsx';

// The renderer imports its float CSS; in node a .css import is an empty module.
register('data:text/javascript,' + encodeURIComponent(
  "export async function load(url, context, next) { return url.endsWith('.css') ? { format: 'module', source: 'export default {};', shortCircuit: true } : next(url, context); }",
));
const { LayoutView, placeOf } = await import('../src/render.tsx');

const fire = checked(JSON.parse(fs.readFileSync(new URL('../layouts/fire.json', import.meta.url), 'utf8')));

function checked(input: unknown): Layout {
  const result = checkLayout(input);
  if (!result.ok) throw new Error(result.reason);
  return result.layout;
}

// Fire's parts as CompanionShell gives them (own and track), drawn as marked elements.
const parts: Parts = {
  rail: { own: (slot) => (slot.axis === 'row' ? 'var(--size-rail)' : null), render: (slot) => <nav data-part="rail" data-side={slot.side ?? ''} /> },
  panel: { track: (slot) => (slot.axis === 'row' ? 'var(--fm-panel-track)' : null), own: () => 'minmax(0, 1fr)', render: (slot) => <aside data-part="panel" data-side={slot.side ?? ''} /> },
  panes: { render: () => <main data-part="panes" /> },
  usage: { own: () => 'auto', render: (slot) => <footer data-part="usage" data-axis={slot.axis} /> },
};

const draw = (layout: Layout, root?: RootProps) => renderToStaticMarkup(<LayoutView layout={layout} parts={parts} root={root} />);

test('fire.json draws today\'s frame: the same tracks, the parts as themselves, the root carrying the shell', () => {
  const html = draw(fire, { className: 'fm-shell', 'data-panel': 'auto' });
  assert.equal(html,
    '<div class="fm-shell" data-panel="auto" data-layout-node="root" data-layout-axis="column" style="display:grid;grid-template-columns:minmax(0, 1fr);grid-template-rows:minmax(0px, 1fr) auto">'
    + '<div data-layout-node="frame" data-layout-axis="row" style="display:grid;grid-template-columns:var(--size-rail) var(--fm-panel-track) minmax(0px, 1fr);grid-template-rows:minmax(0, 1fr);min-width:0;min-height:0">'
    + '<nav data-part="rail" data-side="start"></nav><aside data-part="panel" data-side="start"></aside><main data-part="panes"></main>'
    + '</div><footer data-part="usage" data-axis="column"></footer></div>');
});

const panelRight = checked({
  id: 'root', type: 'column', children: [
    { id: 'frame', type: 'row', children: [
      { id: 'rail', type: 'block', content: { block: 'rail' } },
      { id: 'panes', type: 'block', size: { weight: 1 }, content: { block: 'panes' } },
      { id: 'panel', type: 'block', content: { block: 'panel' } },
    ] },
    { id: 'usage', type: 'block', content: { block: 'usage' } },
  ],
});

test('the panel on the right: its column moves after the panes and it is told it is on the far side', () => {
  const html = draw(panelRight);
  assert.match(html, /grid-template-columns:var\(--size-rail\) minmax\(0px, 1fr\) var\(--fm-panel-track\)/);
  assert.match(html, /<nav data-part="rail" data-side="start"><\/nav><main data-part="panes"><\/main><aside data-part="panel" data-side="end"><\/aside>/);
});

test('the panel gets an edge in between weighted tracks and in a column', () => {
  const withSash: Parts = {
    ...parts,
    panel: { ...parts.panel!, sash: ({ axis, side, scale, style }) => <span data-sash={axis + '-' + side} data-scale={scale} style={style} /> },
  };
  const render = (layout: Layout) => renderToStaticMarkup(<LayoutView layout={layout} parts={withSash} />);
  const layout = (type: 'row' | 'column', resizable = true) => checked({ id: 'root', type, resizable, children: [
    { id: 'a', type: 'block', size: { weight: 1 }, content: { block: 'panes' } },
    { id: 'p', type: 'block', content: { block: 'panel' } },
    { id: 'u', type: 'block', size: { weight: 1 }, content: { block: 'usage' } },
  ] });

  assert.deepEqual(placeOf(fire, 'panel', withSash), { axis: 'row', side: 'start' });
  assert.deepEqual(placeOf(panelRight, 'panel', withSash), { axis: 'row', side: 'end' });
  assert.match(render(layout('row')), /<span data-sash="row-end" data-scale="2" style="grid-column:2 \/ span 1;grid-row:1 \/ -1"/);
  assert.match(render(layout('column')), /<span data-sash="column-end" data-scale="2" style="grid-column:1 \/ -1;grid-row:2 \/ span 1"/);
  assert.doesNotMatch(render(fire), /ml-track-overlay/);
  assert.doesNotMatch(render(layout('column', false)), /data-sash/);
  assert.doesNotMatch(render(checked({ id: 'root', type: 'column', children: [
    { id: 'p', type: 'block', content: { block: 'panel' } },
    { id: 'a', type: 'block', hidden: true, content: { block: 'panes' } },
  ] })), /data-sash/);
});

test('hidden nodes take no track; px and weight sizes become tracks; min and max bound an own size', () => {
  const layout = checked({ id: 'root', type: 'row', children: [
    { id: 'rail', type: 'block', min: 40, max: 64, content: { block: 'rail' } },
    { id: 'panel', type: 'block', hidden: true, content: { block: 'panel' } },
    { id: 'panes', type: 'block', size: { weight: 2 }, min: 300, content: { block: 'panes' } },
    { id: 'usage', type: 'block', size: { px: 200 }, content: { block: 'usage' } },
  ] });
  const html = draw(layout);
  assert.match(html, /grid-template-columns:clamp\(40px, var\(--size-rail\), 64px\) minmax\(300px, 2fr\) 200px;/);
  assert.doesNotMatch(html, /data-part="panel"/);
});

test('a stack shows its active child; a block root sits in a one-track column; floats draw framed, with peek', () => {
  const stack = draw(checked({ id: 'root', type: 'stack', active: 'b', children: [
    { id: 'a', type: 'block', content: { block: 'rail' } }, { id: 'b', type: 'block', content: { block: 'panes' } },
  ] }));
  assert.match(stack, /<main data-part="panes"><\/main>/);
  assert.doesNotMatch(stack, /data-part="rail"/);
  const lone = draw(checked({ id: 'root', type: 'block', content: { block: 'panes' } }), { className: 'fm-shell' });
  assert.match(lone, /^<div class="fm-shell" data-layout-node="root-frame" data-layout-axis="column" style="display:grid;grid-template-columns:minmax\(0, 1fr\);grid-template-rows:minmax\(0px, 1fr\)"><main/);
  const floating = draw(checked({ id: 'root', type: 'row', children: [{ id: 'panes', type: 'block', content: { block: 'panes' } }],
    floating: [{ id: 'meter', content: { block: 'usage' }, edge: 'right', align: 'end', peek: 24 }] }));
  assert.match(floating, /position:relative/);
  assert.match(floating, /<div class="ml-float" data-layout-float="meter" data-edge="right" data-align="end" data-peek="" style="--ml-peek:24px"><footer data-part="usage" data-axis="float"><\/footer><\/div>/);
});

test('a part a door doesn\'t give is left out (another app may lack one), never an error', () => {
  const html = renderToStaticMarkup(<LayoutView layout={fire} parts={{ panes: parts.panes }} />);
  assert.match(html, /<main data-part="panes"><\/main>/);
  assert.doesNotMatch(html, /data-part="rail"/);
});
