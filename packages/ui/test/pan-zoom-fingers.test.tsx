// The picture viewer under fingers: two zoom it where they are, one drags it, a tap flips it. A mouse is as it was.
import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { usePanZoomViewport, type PanZoomViewport } from '../src/orca/components/editor/use-pan-zoom-viewport';

const canvas = { clientWidth: 432, clientHeight: 632, addEventListener() {}, removeEventListener() {},
  setPointerCapture() {}, getBoundingClientRect: () => ({ left: 10, top: 20 }) };
Object.assign(globalThis, {
  window: { addEventListener() {}, removeEventListener() {} },
  ResizeObserver: class {
    constructor(private readonly told: () => void) {}
    observe() { this.told(); }
    disconnect() {}
  },
});

/** A picture of 800 by 800 on a canvas of 432 by 632, so half its size when it fits; `contain` as the file viewer has it. */
function viewer(contain = false) {
  let now!: PanZoomViewport;
  const content = { width: 800, height: 800 };
  function Viewer() { now = usePanZoomViewport({ content, contain }); return null; }
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => { tree = TestRenderer.create(<Viewer />); });
  act(() => now.setCanvas(canvas as unknown as HTMLDivElement));
  const send = (name: keyof PanZoomViewport['canvasHandlers']) => (id: number, x: number, y: number, pointerType = 'touch') =>
    act(() => now.canvasHandlers[name]!({ button: 0, pointerId: id, clientX: x, clientY: y, altKey: false, pointerType, currentTarget: canvas } as never));
  const lost = send('onLostPointerCapture'), up = send('onPointerUp');
  return {
    now: () => now, down: send('onPointerDown'), move: send('onPointerMove'), cancel: send('onPointerCancel'),
    up: (...at: Parameters<typeof up>) => { up(...at); lost(...at); }, // as a browser does
    /** The place in the picture that lies under this place of the window. */
    under: (x: number, y: number) => ({ x: (x - 10 - now.offset!.x) / now.scale, y: (y - 20 - now.offset!.y) / now.scale }),
    end: () => act(() => tree.unmount()),
  };
}
const near = (a: { x: number; y: number }, b: { x: number; y: number }) => assert.ok(Math.hypot(a.x - b.x, a.y - b.y) < 1e-6, `${JSON.stringify(a)} is not ${JSON.stringify(b)}`);

for (const contain of [false, true]) test(`two fingers zoom at the place between them, and back (${contain ? 'a file' : 'a chat'})`, () => {
  const v = viewer(contain);
  assert.equal(v.now().scale, 0.5);
  v.down(1, 200, 300);
  v.down(2, 240, 340);
  const held = v.under(220, 320);
  v.move(1, 160, 260);
  v.move(2, 280, 380);
  assert.ok(Math.abs(v.now().scale - 1.5) < 1e-9, 'three times as far apart, three times as large');
  near(v.under(220, 320), held);
  v.move(1, 200, 300);
  v.move(2, 240, 340);
  assert.ok(Math.abs(v.now().scale - 0.5) < 1e-9);
  v.end();
});

test('the finger that stays drags on, and its leaving is no tap', () => {
  const v = viewer();
  v.down(1, 200, 300);
  v.down(2, 240, 340);
  v.move(2, 280, 380);
  v.up(2, 280, 380);
  const { scale, offset } = v.now();
  v.move(1, 201, 302);
  assert.equal(v.now().scale, scale);
  near(v.now().offset!, { x: offset!.x + 1, y: offset!.y + 2 });
  v.up(1, 201, 302);
  assert.equal(v.now().scale, scale, 'a tap would have fitted it again');
  v.end();
});

test('a third finger changes nothing, and one iOS takes away leaves the others right', () => {
  const v = viewer();
  v.down(1, 200, 300);
  v.down(2, 240, 340);
  v.down(3, 20, 30);
  v.move(3, 400, 600);
  assert.equal(v.now().scale, 0.5);
  v.cancel(1, 200, 300);
  v.cancel(2, 240, 340);
  v.down(4, 220, 320);
  v.up(4, 220, 320);
  assert.equal(v.now().scale, 1, 'the next tap is a tap');
  v.end();
});

test('one finger still drags, a tap still flips fit and actual size, and a mouse still only clicks', () => {
  const v = viewer();
  v.down(1, 200, 300);
  v.move(1, 230, 300);
  v.up(1, 230, 300);
  assert.equal(v.now().scale, 0.5);
  near(v.now().offset!, { x: 46, y: 116 });
  v.down(1, 200, 300);
  v.up(1, 200, 300);
  assert.equal(v.now().scale, 1);
  v.down(9, 200, 300, 'mouse');
  v.up(9, 200, 300, 'mouse');
  assert.equal(v.now().isFitted, true);
  v.down(9, 200, 300, 'mouse');
  v.move(9, 260, 300, 'mouse');
  v.up(9, 260, 300, 'mouse');
  assert.equal(v.now().isFitted, true, 'a mouse drags with Alt only');
  v.end();
});
