// Touch on the iPad: a tab or a chat row lifts after a short hold, a swipe stays the browser's (a scroll), and once a
// drag is under way the finger's moves are kept from the browser, so it never turns into a pan half way
// (packages/transcript/src/orca/components/tab-group/tab-drag-pointer-sensor.ts). The mouse keeps Orca's 12 px distance.
import test from 'node:test';
import assert from 'node:assert/strict';

const scope = globalThis as Record<string, unknown>;
class FakeWindow extends EventTarget {
  setTimeout = setTimeout;
  clearTimeout = clearTimeout;
}
const marks = new Set<string>();
class FakeDocument extends EventTarget {
  defaultView = new FakeWindow();
  documentElement = { setAttribute: (name: string) => marks.add(name), removeAttribute: (name: string) => marks.delete(name) };
  getSelection() { return { removeAllRanges() {} }; }
}
const doc = new FakeDocument();
scope.Document ??= class {};
scope.Node ??= class {};
scope.document = doc;
scope.window = doc.defaultView;

const { TabDragPointerSensor, tabDragActivationFor, TAB_DRAG_TOUCH_HOLD_MS, TAB_DRAG_TOUCH_TOLERANCE_PX } =
  await import('../src/orca/components/tab-group/tab-drag-pointer-sensor.ts');

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const at = (type: string, x: number, y: number) => Object.assign(new Event(type, { cancelable: true }), { clientX: x, clientY: y });

function press(pointerType: 'touch' | 'mouse', x = 100, y = 100, pointerId?: number) {
  const calls: string[] = [];
  const sensor = new TabDragPointerSensor({
    active: 'tab:g1:a',
    activeNode: { current: null },
    event: { type: 'pointerdown', pointerType, pointerId, clientX: x, clientY: y, target: doc, isPrimary: true, button: 0 },
    context: {} as never,
    options: { activationConstraint: { distance: 12 } },
    onStart: () => calls.push('start'),
    onMove: () => calls.push('move'),
    onEnd: () => calls.push('end'),
    onCancel: () => calls.push('cancel'),
    onAbort: () => calls.push('abort'),
    onPending: () => calls.push('pending'),
  } as never);
  return { sensor, calls };
}

test('a touch holds to lift; the mouse and the pen keep the distance', () => {
  assert.deepEqual(tabDragActivationFor('touch', { distance: 12 }), { delay: TAB_DRAG_TOUCH_HOLD_MS, tolerance: TAB_DRAG_TOUCH_TOLERANCE_PX });
  assert.deepEqual(tabDragActivationFor('mouse', { distance: 12 }), { distance: 12 });
  assert.deepEqual(tabDragActivationFor('pen', { distance: 12 }), { distance: 12 });
});

test('touch: a held finger lifts the tab, and from then on its moves are kept from the browser', async () => {
  const { calls } = press('touch');
  const early = new Event('touchmove', { cancelable: true });
  doc.dispatchEvent(at('pointermove', 103, 101));
  doc.dispatchEvent(early);
  assert.equal(early.defaultPrevented, false, 'before the hold, a touch move is still the browser\'s');
  assert.ok(!calls.includes('start'));
  await sleep(TAB_DRAG_TOUCH_HOLD_MS + 50);
  assert.ok(calls.includes('start'), 'the hold lifts it');
  assert.ok(marks.has('data-finger-lift'), 'the copy that follows the finger is no text iOS may select: no magnifier over it');
  const late = new Event('touchmove', { cancelable: true });
  doc.dispatchEvent(late);
  assert.equal(late.defaultPrevented, true, 'a lifted tab\'s touch moves never become a pan');
  doc.dispatchEvent(at('pointermove', 300, 400));
  assert.ok(calls.includes('move'));
  doc.dispatchEvent(at('pointerup', 300, 400));
  assert.equal(calls.at(-1), 'end');
  const after = new Event('touchmove', { cancelable: true });
  doc.dispatchEvent(after);
  assert.equal(after.defaultPrevented, false, 'the next gesture is the browser\'s again');
  assert.equal(marks.size, 0, 'and text can be selected again');
});

test('touch: a swipe before the hold is a scroll, never a drag', async () => {
  const { calls } = press('touch');
  doc.dispatchEvent(at('pointermove', 100, 100 + TAB_DRAG_TOUCH_TOLERANCE_PX + 4));
  await sleep(TAB_DRAG_TOUCH_HOLD_MS + 50);
  assert.ok(!calls.includes('start'));
  assert.ok(calls.includes('cancel'));
});

test('mouse: Orca\'s 12 px distance, no hold', async () => {
  const { calls } = press('mouse');
  doc.dispatchEvent(at('pointermove', 120, 100));
  doc.dispatchEvent(at('pointermove', 125, 100));
  assert.ok(calls.includes('start'));
  doc.dispatchEvent(at('pointerup', 125, 100));
});

test('the window getting the focus ends a mouse\'s drag, never a finger\'s: iOS gives it in the middle of a hold', async () => {
  const finger = press('touch');
  await sleep(TAB_DRAG_TOUCH_HOLD_MS + 50);
  doc.defaultView.dispatchEvent(new Event('focus'));
  doc.dispatchEvent(at('pointermove', 300, 400));
  assert.equal(finger.calls.at(-1), 'move');
  doc.dispatchEvent(at('pointercancel', 300, 400));
  assert.equal(finger.calls.at(-1), 'cancel');
  const mouse = press('mouse');
  doc.defaultView.dispatchEvent(new Event('focus'));
  assert.equal(mouse.calls.at(-1), 'cancel');
});

test('a second finger is not the drag\'s: iOS says "pointerup" for it as it lands, and the tab stays with the first', async () => {
  const { calls } = press('touch', 100, 100, 7);
  await sleep(TAB_DRAG_TOUCH_HOLD_MS + 50);
  assert.ok(calls.includes('start'));
  const of = (pointerId: number, type: string, x: number, y: number) => Object.assign(at(type, x, y), { pointerId });
  const everywhere = (event: () => Event) => { doc.dispatchEvent(event()); doc.defaultView.dispatchEvent(event()); };
  doc.dispatchEvent(of(7, 'pointermove', 100, 200));
  const before = calls.length;
  everywhere(() => of(8, 'pointerup', 300, 500));
  everywhere(() => of(9, 'pointermove', 300, 520));
  everywhere(() => of(9, 'pointercancel', 300, 520));
  everywhere(() => Object.assign(new Event('touchend'), { touches: [{}] }));
  assert.deepEqual(calls.slice(before), [], 'nothing dropped, cancelled or carried to the other finger');
  const late = new Event('touchmove', { cancelable: true });
  doc.dispatchEvent(late);
  assert.equal(late.defaultPrevented, true, 'the first finger still holds the tab: nothing scrolls under it');
  assert.ok(marks.has('data-finger-lift'));
  doc.dispatchEvent(of(7, 'pointermove', 100, 300));
  assert.equal(calls.at(-1), 'move');
  everywhere(() => of(7, 'pointerup', 100, 300));
  assert.equal(calls.at(-1), 'end', 'its own finger drops it');
  assert.equal(calls.filter((call) => call === 'end').length, 1);
  assert.equal(marks.size, 0);
});
