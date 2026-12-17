// An edge's 44 points lie over the controls beside it: a finger's tap there presses the control, a drag moves the edge,
// and a mouse, which grabs the narrow edge itself, never presses anything through it.
import assert from 'node:assert/strict';
import test from 'node:test';

class Stub extends Event { constructor(type: string, init: Record<string, unknown> = {}) { super(type, init as EventInit); for (const [key, value] of Object.entries(init)) if (!(key in this)) Object.defineProperty(this, key, { value }); } }
const scope = globalThis as Record<string, unknown>;
scope.window ??= new EventTarget();
scope.PointerEvent ??= Stub;
scope.MouseEvent ??= Stub;
const { edgeTap } = await import('../src/edge-tap.ts');

function scene(disabled = false) {
  const said: string[] = [];
  const control = { matches: (what: string) => what.includes(':disabled') && disabled, focus() {}, dispatchEvent: (event: Event) => { said.push(event.type); return true; } };
  const picture = { closest: () => control };
  const edge = { contains: (other: unknown) => other === edge, ownerDocument: { elementsFromPoint: () => [edge, picture] } } as unknown as Element;
  return { edge, said };
}
const at = (x: number, pointerType = 'touch') => ({ clientX: x, clientY: 10, pointerType, pointerId: 1 });

test('a tap on the edge presses the control under it, once', () => {
  const { edge, said } = scene();
  const tap = edgeTap(edge, at(10));
  assert.equal(tap.dragging(at(13)), false, 'a finger wanders a little');
  assert.equal(tap.pass(at(13)), true);
  assert.deepEqual(said.filter((type) => type === 'click'), ['click']);
});

test('a drag is the edge\'s, also when it comes back to where it began', () => {
  const { edge, said } = scene();
  const tap = edgeTap(edge, at(10));
  assert.equal(tap.dragging(at(40)), true);
  assert.equal(tap.pass(at(10)), false);
  assert.deepEqual(said, []);
});

test('a mouse drags from its first move and presses nothing; a control that is off takes no tap', () => {
  const mouse = scene();
  const tap = edgeTap(mouse.edge, at(10, 'mouse'));
  assert.equal(tap.dragging(at(10, 'mouse')), true);
  assert.equal(tap.pass(at(10, 'mouse')), false);
  const off = scene(true);
  assert.equal(edgeTap(off.edge, at(10)).pass(at(10)), false);
  assert.deepEqual([...mouse.said, ...off.said], []);
});
