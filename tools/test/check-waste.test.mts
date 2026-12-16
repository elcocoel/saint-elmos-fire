// The waste check (tools/check-waste.mjs): what it finds and what it lets through.
import assert from 'node:assert/strict';
import test from 'node:test';
// @ts-expect-error a plain .mjs tool
import { scan, scanCss } from '../check-waste.mjs';

const rules = (src: string) => scan(src).map((f: { rule: string }) => f.rule);

test('a custom property written on the window\'s root or shell is found; on another element it is not', () => {
  assert.deepEqual(rules(`document.documentElement.style.setProperty('--x', '1px');`), ['root-property']);
  assert.deepEqual(rules(`shell.current?.style.setProperty('--fm-panel', v);`), ['root-property']);
  assert.deepEqual(rules(`root.style.setProperty("--fm-look", v);`), ['root-property']);
  assert.deepEqual(rules(`rail.style.setProperty('--fm-sheet-drag', v);`), []);
  assert.deepEqual(rules(`shell.style.setProperty('transform', v);`), [], 'not a custom property');
  assert.deepEqual(rules(`// shell.style.setProperty('--x', v) in a comment`), []);
});

test('state set in a move, scroll or wheel handler is found unless it waits for a frame', () => {
  assert.deepEqual(rules(`<div onPointerMove={(e) => setX(e.clientX)} />`), ['state-per-event']);
  assert.deepEqual(rules(`<div onScroll={onScroll} />\nconst onScroll = () => { setTop(el.scrollTop); };`), ['state-per-event']);
  assert.deepEqual(rules(`el.addEventListener('wheel', (e) => { setZoom(z => z + e.deltaY); });`), ['state-per-event']);
  assert.deepEqual(rules(`el.addEventListener('scroll', read);\nfunction read() { requestAnimationFrame(() => setTop(1)); }`), []);
  assert.deepEqual(rules(`<div onPointerMove={(e) => moveFrame.push(e.clientX)} />`), []);
  assert.deepEqual(rules(`<div onPointerMove={(e) => el.style.setProperty('--x', e.clientX)} />`), [], 'a style write is not state');
  assert.deepEqual(rules(`<div onPointerMove={(e) => { const t = setTimeout(go, 9); }} />`), [], 'a timer is not state');
  assert.deepEqual(rules(`<div onClick={() => setOpen(true)} />`), [], 'a click is one event');
});

test('storage written per key or per move is found', () => {
  assert.deepEqual(rules(`<input onChange={(e) => localStorage.setItem('k', e.target.value)} />`), ['storage-per-key']);
  assert.deepEqual(rules(`el.addEventListener('pointermove', () => { localStorage.setItem('w', '1'); });`), ['storage-per-event']);
  assert.deepEqual(rules(`<input onBlur={(e) => localStorage.setItem('k', e.target.value)} />`), []);
});

test('a line marked waste-ok is let through', () => {
  assert.deepEqual(rules(`// waste-ok: a slider's value follows the pointer\n<div onPointerMove={(e) => setX(e.clientX)} />`), []);
});

test('a negated :has() over a bare element type is found in a stylesheet; over a class or attribute it is not', () => {
  const css = (src: string) => scanCss(src).map((f: { rule: string }) => f.rule);
  assert.deepEqual(css(`.head:not(:has(h2, p)) + * { margin: 0; }`), ['negated-has']);
  assert.deepEqual(css(`.row > span:not(.text, :has(*)) { font: x; }`), ['negated-has']);
  assert.deepEqual(css(`.option:not(:has(> span)) { x: y; }`), ['negated-has']);
  assert.deepEqual(css(`.head:not([data-copy]) + * { margin: 0; }`), []);
  assert.deepEqual(css(`.head:not(:has(.actions)) { display: none; }`), [], 'a class');
  assert.deepEqual(css(`.row:not(:hover, :has(:focus-visible)) .tools { x: y; }`), [], 'a pseudo-class');
  assert.deepEqual(css(`.group:has(> details) + .group { x: y; }`), [], 'not negated');
  assert.deepEqual(css(`/* .head:not(:has(h2)) */ .x { y: z; }`), [], 'a comment');
});

test('the view model held outside FloorVMHost is found; its definition and its selectors are not', () => {
  assert.deepEqual(rules(`const vm = useFloorVM();`), ['view-model-held']);
  assert.deepEqual(rules(`export function useFloorVM(audioEnabled = true) {`), []);
  assert.deepEqual(rules(`const chat = useFloorVMSelector((vm) => vm.selectedOrcaChatId);`), []);
  assert.deepEqual(rules(`// useFloorVM() in a comment`), []);
});
