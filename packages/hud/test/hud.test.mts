import assert from 'node:assert/strict';
import test from 'node:test';
import { hudIgnoresMouse } from '../src/click-through.ts';
import { hudResizeBounds } from '../src/resize-handle.ts';
import { hudTranscriptHeight } from '../src/layout.ts';
import { HOLD, motion, recentActivity } from '../src/timing.ts';

test('recent activity holds through ambient updates and rearms on a deliberate release', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const edges: boolean[] = [];
  let focused = false;
  const recent = recentActivity(value => edges.push(value), () => focused);
  recent.bump();
  t.mock.timers.tick(HOLD - 1);
  recent.bump();
  t.mock.timers.tick(1);
  assert.deepEqual(edges, [true, false]);

  recent.bump();
  assert.deepEqual(edges, [true, false]);
  recent.bump(true);
  t.mock.timers.tick(500);
  focused = true;
  recent.bump();
  t.mock.timers.tick(700);
  assert.equal(edges.at(-1), true);
  focused = false;
  recent.bump(true);
  t.mock.timers.tick(HOLD - 1);
  assert.equal(edges.at(-1), true);
  t.mock.timers.tick(1);
  assert.equal(edges.at(-1), false);
  assert.deepEqual(motion, { reveal: 110, fade: 180, dim: 270, collapse: 119 });
  recent.close();
});

test('only real content opens the remaining measured viewport', () => {
  assert.equal(hudTranscriptHeight({ barHeight: 58, contentHeight: 0, viewportHeight: 640 }), 0);
  assert.equal(hudTranscriptHeight({ barHeight: 58, contentHeight: 72, viewportHeight: 640 }), 582);
  assert.equal(hudTranscriptHeight({ barHeight: 180, contentHeight: 72, viewportHeight: 160 }), 0);
});

test('all eight resize handles preserve the opposite edges at the minimum size', () => {
  const bounds = { x: 100, y: 200, width: 620, height: 320 };
  for (const dir of ['n', 'ne', 'e', 'se', 's', 'sw', 'w', 'nw'] as const) {
    const west = dir.includes('w'), north = dir.includes('n');
    const next = hudResizeBounds(bounds, dir, west ? 1000 : -1000, north ? 1000 : -1000);
    assert.equal(next.width, /[we]/.test(dir) ? 380 : 620);
    assert.equal(next.height, /[ns]/.test(dir) ? 160 : 320);
    assert.equal(next.x, west ? 340 : 100);
    assert.equal(next.y, north ? 360 : 200);
  }
});

test('click-through distinguishes scaffolding, controls, portalled focus, stale focus and grabs', () => {
  let grabbing = false;
  class Node {
    constructor(readonly parent?: Node, readonly editor = false) {}
    contains(other: Node): boolean { return this === other || !!other.parent && this.contains(other.parent); }
    closest(selector: string): Node | null { return selector === 'textarea' && this.editor ? this : this.parent?.closest(selector) ?? null; }
    querySelector() { return grabbing ? this : null; }
  }
  const body = new Node(), mount = new Node(body), shell = new Node(mount), bar = new Node(shell, true);
  const overlay = new Node(body);
  function ignores(hit: Node | null, active: Node | null = null, focused = true) {
    return hudIgnoresMouse(shell as unknown as Element, hit as unknown as Element, active as unknown as Element, focused);
  }
  for (const node of [null, body, mount, shell]) assert.equal(ignores(node), true);
  assert.equal(ignores(overlay), false);
  assert.equal(ignores(bar), false);
  assert.equal(ignores(null, new Node(bar)), false);
  assert.equal(ignores(null, overlay), false);
  assert.equal(ignores(null, overlay, false), true);
  assert.equal(ignores(null, body), true);
  grabbing = true;
  assert.equal(ignores(null), false);
});
