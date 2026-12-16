import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import React, { useRef } from 'react';
import TestRenderer, { act } from 'react-test-renderer';

const store = new Map<string, string>();
const scope = globalThis as Record<string, unknown>;
scope.window = globalThis;
scope.localStorage = {
  getItem: (key: string) => store.get(key) ?? null,
  setItem: (key: string, value: string) => store.set(key, value),
  removeItem: (key: string) => store.delete(key),
};
// Frames run when the test says so: a released sash hands its size to the shell a frame later.
let frames = new Map<number, () => void>();
let nextFrame = 1;
scope.requestAnimationFrame = (run: () => void) => { const id = nextFrame++; frames.set(id, run); return id; };
scope.cancelAnimationFrame = (id: number) => { frames.delete(id); };
const frame = () => { const due = [...frames.values()]; frames = new Map(); for (const run of due) run(); return due.length; };

const { usePanelSize, HELD } = await import('../src/panel-width.ts');

/** An element's inline style, as the code under test writes it. */
function styled() {
  const props = new Map<string, string>();
  let writes = 0;
  return { props, get writes() { return writes; },
    style: { setProperty: (key: string, value: string) => { writes++; props.set(key, value); }, removeProperty: (key: string) => props.delete(key) } };
}

function probe(initial: Record<string, string> = {}) {
  store.clear();
  frames = new Map();
  for (const [key, value] of Object.entries(initial)) store.set('fire.' + key, value);
  const shell = { ...styled(), attrs: new Map<string, string>(),
    setAttribute(key: string, value: string) { this.attrs.set(key, value); }, removeAttribute(key: string) { this.attrs.delete(key); } };
  let panel!: ReturnType<typeof usePanelSize>;
  let renders = 0;
  function Probe() {
    renders++;
    panel = usePanelSize(useRef(shell as unknown as HTMLElement));
    return null;
  }
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => { renderer = TestRenderer.create(<Probe />); });
  const value = (key: string) => shell.props.get('--fm-' + key);
  const kept = (key: string) => store.get('fire.' + key);
  return { get panel() { return panel; }, get renders() { return renders; }, value, kept, attrs: shell.attrs, shell,
    unmount: () => act(() => renderer.unmount()) };
}

type Sash = ReturnType<ReturnType<typeof usePanelSize>['sash']>;
/** A sash in its grid: the grid (the handle's parent) holds the panel, whose contents are two elements. */
function hand(width: number, height = width, parentIsTrack = true) {
  let captured: number | undefined;
  const grid = styled();
  const contents = [styled(), styled()];
  const panel = { getBoundingClientRect: () => ({ width, height }), children: contents };
  const parent = { ...grid,
    getBoundingClientRect: () => parentIsTrack ? { width, height } : { width: 1440, height: 900 },
    querySelector: () => panel };
  const target = { setPointerCapture: (id: number) => { captured = id; }, setAttribute() {}, removeAttribute() {}, parentElement: parent };
  const at = (clientX: number, clientY = clientX, pointerId = 1) => ({
    pointerId, clientX, clientY, button: 0, preventDefault() {}, currentTarget: target,
  }) as unknown as Parameters<Sash['onPointerDown']>[0];
  return { at, grid, contents, get captured() { return captured; }, size: (w: number, h = w) => { width = w; height = h; } };
}

test('each remembered dimension is available for the first render', () => {
  const p = probe({ 'panel-width': '380', 'panel-height': '290', 'tools-width': '4700' });
  assert.equal(p.panel.style['--fm-panel-width'], '380px');
  assert.equal(p.panel.style['--fm-panel-height'], '290px');
  assert.equal(p.panel.style['--fm-tools-width'], '4000px');
  p.unmount();
});

test('a held panel sash writes its size on the grid and the panel contents, never on the shell', () => {
  const p = probe({ 'panel-width': '380' });
  const sash = p.panel.sash('panel-width', 'row', 'start');
  const h = hand(380);
  sash.onPointerDown(h.at(400));
  for (let x = 401; x <= 440; x++) sash.onPointerMove(h.at(x));
  const held = 'clamp(var(--fm-panel-lo), 420px, var(--fm-panel-hi))';
  assert.equal(h.grid.props.get('--fm-panel-width-held'), held);
  for (const content of h.contents) assert.equal(content.props.get('--fm-panel-width-held'), held);
  assert.equal(p.shell.writes, 0, 'the shell keeps its size while the sash is held');
  assert.equal(p.attrs.get('data-sizing'), 'row');
  assert.equal(frames.size, 0, 'nothing waits for a frame');
  assert.equal(p.renders, 1);
  assert.equal(p.kept('panel-width'), '380');
  p.unmount();
});

test('the shared sash follows the correct pointer and commits the measured width only on release', () => {
  const p = probe({ 'panel-width': '380' });
  const tools = p.panel.sash('tools-width', 'row', 'end');
  const h = hand(264);
  tools.onPointerDown(h.at(1000));
  assert.equal(h.captured, 1);
  tools.onPointerMove(h.at(800, 20, 2));
  assert.equal(h.grid.props.get('--fm-tools-width-held'), undefined);
  tools.onPointerMove(h.at(900, 20));
  assert.equal(h.grid.props.get('--fm-tools-width-held'), '364px', 'the tools frame clamps the raw size itself');
  assert.equal(p.value('tools-width'), undefined);
  assert.equal(p.renders, 1);
  assert.equal(p.kept('tools-width'), undefined);
  h.size(330);
  act(() => tools.onPointerUp(h.at(900)));
  assert.equal(p.attrs.has('data-sizing'), false, 'let go: what waited for the release runs now');
  assert.equal(h.grid.props.get('--fm-tools-width-held'), '330px', 'the frame stays at the measured size');
  assert.equal(p.kept('tools-width'), '330', 'stored at once: a reload right after the release keeps it');
  assert.equal(p.value('tools-width'), undefined, 'the shell takes it a frame later');
  act(() => { frame(); });
  assert.equal(p.value('tools-width'), undefined);
  act(() => { frame(); });
  assert.equal(p.value('tools-width'), '330px');
  assert.equal(p.kept('tools-width'), '330');
  assert.equal(p.kept('panel-width'), '380');
  assert.equal(h.grid.props.size, 0, 'released: the held size is gone');
  assert.equal(p.attrs.has('data-sizing'), false);
  p.unmount();
});

test('a release keeps the measured width, rounded, and hands it to the shell a frame later', () => {
  const p = probe({ 'panel-width': '300' });
  const sash = p.panel.sash('panel-width', 'row', 'start');
  const h = hand(300);
  sash.onPointerDown(h.at(100));
  sash.onPointerMove(h.at(150.4));
  assert.equal(h.grid.props.get('--fm-panel-width-held'), 'clamp(var(--fm-panel-lo), 350.4px, var(--fm-panel-hi))');
  h.size(350.4);
  act(() => sash.onPointerUp(h.at(150.4)));
  for (const holder of [h.grid, ...h.contents]) {
    assert.equal(holder.props.get('--fm-panel-width-held'), 'clamp(var(--fm-panel-lo), 350px, var(--fm-panel-hi))', 'held at the width that is kept');
  }
  assert.equal(p.kept('panel-width'), '350');
  assert.equal(p.shell.writes, 0);
  act(() => { frame(); frame(); });
  assert.equal(frames.size, 0);
  assert.equal(p.value('panel-width'), '350px');
  assert.equal(p.panel.size('panel-width'), 350);
  for (const holder of [h.grid, ...h.contents]) assert.equal(holder.props.size, 0);
  p.unmount();
});

test('a drag that starts before the hand-over keeps holding the panel', () => {
  const p = probe({ 'panel-width': '300' });
  const sash = p.panel.sash('panel-width', 'row', 'start');
  const h = hand(300);
  sash.onPointerDown(h.at(100));
  sash.onPointerMove(h.at(120));
  h.size(320);
  act(() => sash.onPointerUp(h.at(120)));
  sash.onPointerDown(h.at(120, 120, 2));
  sash.onPointerMove(h.at(140, 140, 2));
  act(() => { frame(); frame(); });
  assert.equal(p.kept('panel-width'), '320', 'the first drag is kept');
  assert.equal(h.grid.props.get('--fm-panel-width-held'), 'clamp(var(--fm-panel-lo), 340px, var(--fm-panel-hi))', 'the second still holds');
  p.unmount();
});

test('a column drag uses Y and cancellation leaves the previous preferred height', () => {
  const p = probe({ 'panel-height': '410' });
  const sash = p.panel.sash('panel-height', 'column', 'start');
  const h = hand(800, 260, false);
  sash.onPointerDown(h.at(500, 220));
  sash.onPointerMove(h.at(1, 270));
  assert.equal(h.grid.props.get('--fm-panel-height-held'), 'clamp(var(--fm-panel-height-lo), 310px, var(--fm-panel-height-hi))');
  assert.equal(h.contents[0]!.props.size, 0, 'a height is read by the grid alone');
  sash.onPointerCancel(h.at(1, 270));
  assert.equal(h.grid.props.size, 0);
  assert.equal(p.value('panel-height'), undefined, 'the shell was never touched');
  assert.equal(p.panel.style['--fm-panel-height'], '410px');
  assert.equal(p.kept('panel-height'), '410');
  assert.equal(p.attrs.has('data-sizing'), false);
  p.unmount();
});

test('a press without a move keeps everything as it was', () => {
  const p = probe({ 'panel-width': '380' });
  const sash = p.panel.sash('panel-width', 'row', 'start');
  const h = hand(380);
  sash.onPointerDown(h.at(400));
  sash.onPointerMove(h.at(400));
  act(() => sash.onPointerUp(h.at(400)));
  assert.equal(frames.size, 0);
  assert.equal(p.shell.writes, 0);
  assert.equal(p.kept('panel-width'), '380');
  assert.equal(p.renders, 1);
  p.unmount();
});

test('Fire’s existing panel reset removes its preference, and tools follow Orca’s mouse behavior', () => {
  const p = probe({ 'panel-width': '380', 'tools-width': '470', 'panel-height': 'broken' });
  assert.equal(p.panel.style['--fm-panel-height'], undefined);
  const reset = p.panel.sash('panel-width', 'row', 'start').onDoubleClick;
  assert.ok(reset);
  act(() => reset(hand(380).at(380)));
  assert.equal(p.panel.style['--fm-panel-width'], undefined);
  assert.equal(p.kept('panel-width'), undefined);
  assert.equal(p.panel.sash('tools-width', 'row', 'end').onDoubleClick, undefined);
  assert.equal(p.kept('tools-width'), '470');
  p.unmount();
});

test('a held size is the shell’s own clamp, and the elements that read it are the only ones holding it', () => {
  const css = readFileSync('packages/side-pane/src/shell.css', 'utf8').replace(/\s+/g, ' ');
  const bot = readFileSync('packages/side-pane/src/bot-page/bot-page.css', 'utf8').replace(/\s+/g, ' ');
  const shellTs = readFileSync('packages/side-pane/src/CompanionShell.tsx', 'utf8');
  const declared = (name: string) => css.match(new RegExp(`${name}: ([^;]+);`))?.[1];
  assert.equal(declared('--fm-panel'), HELD['panel-width']('var(--fm-panel-width, var(--fm-panel-usual))'));
  assert.equal(declared('--fm-panel-height-track'), HELD['panel-height']('var(--fm-panel-height)'));
  for (const key of ['panel-width', 'panel-height', 'tools-width']) {
    assert.match(css, new RegExp(`@property --fm-${key}-held \\{ syntax: '\\*'; inherits: false; \\}`), `${key}: not inherited`);
  }
  assert.match(css, /\.fm-sidebar > \* \{ width: var\(--fm-panel-width-held, var\(--fm-panel\)\); \}/);
  assert.match(css, /var\(--fm-tools-width-held, var\(--fm-tools-width, var\(--size-sidebar\)\)\)/);
  assert.match(bot, /var\(--fm-tools-width-held, var\(--fm-tools-width, var\(--size-bot-panel\)\)\)/);
  assert.match(shellTs, /'var\(--fm-panel-width-held, var\(--fm-panel-track\)\)'/);
  assert.match(shellTs, /`var\(--fm-panel-height-held, var\(--fm-panel-height-track, \$\{fallback\}\)\)`/);
});
