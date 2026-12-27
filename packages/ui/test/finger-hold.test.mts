// A finger that rests, everywhere the same (packages/ui/src/finger-hold.ts): 250 ms lift what can be dragged, 500 ms
// open the element's own right-click menu; moving on with a lifted thing closes the menu and drags. A swipe is the
// browser's, and a mouse is as it was.
import assert from 'node:assert/strict';
import test from 'node:test';

class Element extends EventTarget {
  isConnected = true;
  menus = 0; handles = true; tagName = 'BUTTON';
  closest() { return null; }
  dispatchEvent(event: Event) { // the way up a page: here, its document, the window
    super.dispatchEvent(event);
    if (event.type === 'contextmenu') { if (this.handles) { this.menus += 1; event.preventDefault(); } doc.dispatchEvent(clone(event)); }
    return !event.defaultPrevented;
  }
}
const clone = (event: Event) => event; // an EventTarget takes the same event again once it is done
const marks = new Set<string>();
const documentElement = { setAttribute: (name: string) => marks.add(name), removeAttribute: (name: string) => marks.delete(name) };
const doc = Object.assign(new EventTarget(), { elementFromPoint: () => null, documentElement });
const win = Object.assign(new EventTarget(), {});
const scope = globalThis as Record<string, unknown>;
Object.assign(scope, { window: win, document: doc, Element, Node: Element });
scope.MouseEvent = class extends Event {
  clientX: number; clientY: number; button: number;
  constructor(type: string, init: MouseEventInit) { super(type, init); this.clientX = init.clientX!; this.clientY = init.clientY!; this.button = init.button!; }
};
const { fingerLift, fingerEdge, fingerTap, installFingerMenus, askedByFinger, ownFinger, LIFT_MS, MENU_MS, HOLD_SLOP_PX } = await import('../src/finger-hold.ts');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const at = (x: number, y: number) => ({ clientX: x, clientY: y });
const send = (type: string, target: Element, x: number, y: number, pointerType = 'touch') => {
  const event = Object.assign(new Event(type, { cancelable: true }), { pointerType, pointerId: 1, isPrimary: true, clientX: x, clientY: y });
  Object.defineProperty(event, 'target', { value: target, configurable: true });
  win.dispatchEvent(event);
};
const touchMove = (on: EventTarget) => { const event = new Event('touchmove', { cancelable: true }); on.dispatchEvent(event); return event.defaultPrevented; };

test('a drag: the mouse carries at once; a finger after the hold; a swipe never', async () => {
  assert.equal(fingerLift({ pointerType: 'mouse', ...at(0, 0) }, doc as never).carries(at(1, 0)), true);
  const swipe = fingerLift({ pointerType: 'touch', ...at(0, 0) }, doc as never);
  assert.equal(swipe.carries(at(HOLD_SLOP_PX + 2, 0)), false);
  await sleep(LIFT_MS + 40);
  assert.equal(swipe.carries(at(60, 0)), false, 'the swipe stays the browser\'s');
  assert.equal(touchMove(doc), false);
  const held = fingerLift({ pointerType: 'touch', ...at(0, 0) }, doc as never);
  assert.equal(held.carries(at(3, 0)), false, 'not lifted yet');
  await sleep(LIFT_MS + 40);
  assert.equal(held.carries(at(60, 0)), true);
  assert.equal(touchMove(doc), true, 'nothing scrolls under a lifted thing');
  held.end();
  assert.equal(touchMove(doc), false);
});

test('a lifted thing: from the lift until the finger leaves, iOS finds no text to select, in the copy under the finger neither', async () => {
  const held = fingerLift({ pointerType: 'touch', ...at(0, 0) }, doc as never);
  await sleep(LIFT_MS - 100);
  assert.equal(marks.has('data-finger-lift'), false, 'a finger that only rests a moment selects as it did');
  await sleep(140);
  assert.ok(marks.has('data-finger-lift'), 'before the menu opens: iOS reads what lies under the finger then, and shows its magnifier over text');
  const second = ownFinger(doc as never);
  held.end();
  assert.ok(marks.has('data-finger-lift'), 'another thing is still lifted');
  second();
  assert.equal(marks.size, 0, 'text can be selected again');
  ownFinger(doc as never);
  win.dispatchEvent(new Event('pointercancel'));
  assert.equal(marks.size, 0, 'iOS took the touch away');
  assert.equal(fingerLift({ pointerType: 'mouse', ...at(0, 0) }, doc as never).carries(at(9, 9)), true);
  assert.equal(marks.size, 0, 'a mouse selects as it did');
});

test('a second finger: the lift stays with the finger that lifted (iOS says "pointerup" for the second as it lands)', async () => {
  const of = (type: string, init: object) => Object.assign(new Event(type), init);
  ownFinger(doc as never, 1);
  win.dispatchEvent(of('pointerup', { pointerId: 2 }));
  win.dispatchEvent(of('pointercancel', { pointerId: 3 }));
  win.dispatchEvent(of('touchend', { touches: [{}] }));
  assert.equal(touchMove(doc), true, 'another finger came and went');
  assert.ok(marks.has('data-finger-lift'));
  win.dispatchEvent(of('pointerup', { pointerId: 1 }));
  assert.equal(touchMove(doc), false, 'its own finger left');
  assert.equal(marks.size, 0);
  ownFinger(doc as never, 1);
  win.dispatchEvent(of('touchcancel', { touches: [] }));
  assert.equal(touchMove(doc), false, 'no finger is left');
  const held = fingerLift({ pointerType: 'touch', pointerId: 5, ...at(0, 0) }, doc as never);
  await sleep(LIFT_MS + 40);
  win.dispatchEvent(of('pointerup', { pointerId: 6 }));
  assert.equal(touchMove(doc), true, 'a lifted thing knows its finger');
  held.end();
  assert.equal(marks.size, 0);
});

test('an edge or a divider is a finger\'s from the press on: iOS finds no text to select while it is held, with a second finger down neither', () => {
  const of = (type: string, init: object) => Object.assign(new Event(type), init);
  const mouse = fingerEdge({ pointerType: 'mouse', pointerId: 1 }, doc as never);
  assert.equal(marks.size, 0, 'a mouse selects as it did');
  assert.equal(touchMove(doc), false);
  mouse();
  const release = fingerEdge({ pointerType: 'touch', pointerId: 4 }, doc as never);
  assert.ok(marks.has('data-finger-lift'), 'at once: an edge waits for no hold');
  assert.equal(touchMove(doc), true);
  win.dispatchEvent(of('pointerup', { pointerId: 5 }));
  assert.ok(marks.has('data-finger-lift'), 'a second finger came and went');
  release();
  assert.equal(marks.size, 0);
  assert.equal(touchMove(doc), false);
  fingerEdge({ pointerType: 'touch', pointerId: 4 }, doc as never);
  win.dispatchEvent(of('pointercancel', { pointerId: 4 }));
  assert.equal(marks.size, 0, 'the finger leaving gives it back too');
});

test('a tap on a surface that keeps its touches (a terminal\'s screen): heard inside the touch; a swipe, a hold, a second finger and a mouse are none', () => {
  const screen = new EventTarget();
  let taps = 0;
  const away = fingerTap(screen, () => { taps += 1; });
  const say = (type: string, { timeStamp, ...init }: { timeStamp: number } & Record<string, unknown>) => {
    const event = Object.assign(new Event(type), { pointerType: 'touch', pointerId: 7, isPrimary: true, ...init });
    Object.defineProperty(event, 'timeStamp', { value: timeStamp });
    screen.dispatchEvent(event);
  };
  say('pointerdown', { ...at(100, 100), timeStamp: 1000 });
  say('pointerup', { ...at(102, 101), timeStamp: 1080 });
  assert.equal(taps, 1, 'down and up again: a tap, while the touch is still being handled');
  say('pointerdown', { ...at(100, 100), timeStamp: 2000 });
  say('pointerup', { ...at(100, 100 + HOLD_SLOP_PX + 1), timeStamp: 2080 });
  assert.equal(taps, 1, 'a swipe scrolls');
  say('pointerdown', { ...at(100, 100), timeStamp: 3000 });
  say('pointerup', { ...at(100, 100), timeStamp: 3000 + MENU_MS });
  assert.equal(taps, 1, 'a hold opened the menu');
  say('pointerdown', { ...at(100, 100), timeStamp: 4000 });
  say('pointerdown', { ...at(300, 100), timeStamp: 4040, pointerId: 8, isPrimary: false });
  say('pointerup', { ...at(300, 100), timeStamp: 4040, pointerId: 8, isPrimary: false }); // iOS, as the second finger lands
  say('pointerup', { ...at(100, 100), timeStamp: 4100 });
  assert.equal(taps, 1, 'two fingers');
  say('pointerdown', { ...at(100, 100), timeStamp: 5000 });
  say('pointercancel', { ...at(100, 100), timeStamp: 5020 });
  say('pointerup', { ...at(100, 100), timeStamp: 5040 });
  assert.equal(taps, 1, 'iOS took the touch away');
  say('pointerdown', { ...at(100, 100), timeStamp: 6000, pointerType: 'mouse' });
  say('pointerup', { ...at(100, 100), timeStamp: 6050, pointerType: 'mouse' });
  assert.equal(taps, 1, 'a mouse has its click');
  away();
  say('pointerdown', { ...at(100, 100), timeStamp: 7000 });
  say('pointerup', { ...at(100, 100), timeStamp: 7050 });
  assert.equal(taps, 1, 'ended');
});

test('iOS takes the touch away half way: the finger is given back', () => {
  for (const type of ['pointercancel', 'pointerup', 'touchcancel']) {
    ownFinger(doc as never);
    assert.equal(touchMove(doc), true);
    win.dispatchEvent(new Event(type));
    assert.equal(touchMove(doc), false, type);
  }
});

test('a menu: a held finger opens the right-click\'s own, once; a tap, a swipe, a mouse and a second finger open none', async () => {
  const away = installFingerMenus();
  const row = new Element();
  let seen: Event | null = null;
  row.addEventListener('contextmenu', (event) => { seen = event; });
  send('pointerdown', row, 40, 50);
  await sleep(MENU_MS + 40);
  assert.equal(row.menus, 1);
  assert.deepEqual([(seen as never as MouseEvent).clientX, (seen as never as MouseEvent).clientY], [40, 50], 'where the finger is');
  assert.equal(askedByFinger(seen!), true);
  assert.equal(touchMove(win), true, 'the list holds still under its menu');
  assert.ok(marks.has('data-finger-menu'), 'iOS finds no text to select under the menu that just opened');
  send('pointerup', row, 40, 50);
  assert.equal(marks.size, 0, 'text can be selected again');

  for (const other of [
    () => { send('pointerdown', row, 0, 0); send('pointerup', row, 0, 0); },
    () => { send('pointerdown', row, 0, 0); send('pointermove', row, 0, 30); },
    () => { send('pointerdown', row, 0, 0); send('pointercancel', row, 0, 0); },
    () => send('pointerdown', row, 0, 0, 'mouse'),
    () => send('pointerdown', row, 0, 0, 'pen'),
  ]) {
    row.menus = 0;
    other();
    await sleep(MENU_MS + 40);
    assert.equal(row.menus, 0);
  }
  const plain = new Element();
  plain.handles = false;
  send('pointerdown', plain, 0, 0);
  await sleep(MENU_MS + 40);
  assert.equal(touchMove(win), false, 'an element with no menu: the finger is the browser\'s, to select text');
  assert.equal(marks.size, 0);
  send('pointerup', plain, 0, 0);
  away();
});

test('moving on closes the menu the hold opened: a drag of ours, and one of the browser\'s own (files, bots, board cards)', async () => {
  const { createElement } = await import('react');
  const { act, create } = await import('react-test-renderer');
  const { useDismiss } = await import('../src/dismiss.ts');
  scope.IS_REACT_ACT_ENVIRONMENT = true;
  const away = installFingerMenus();
  const row = new Element();
  let closed: string[] = [];
  const Open = ({ name }: { name: string }) => { useDismiss(true, () => closed.push(name)); return null; };
  const over = (x: number, y: number) => win.dispatchEvent(Object.assign(new Event('dragover'), { clientX: x, clientY: y }));
  const under = await act(() => create(createElement(Open, { name: 'under' })));
  // iOS lifts the browser's own drags itself, under a finger still resting, and takes the touch away as it does.
  const lift = async () => { send('pointercancel', row, 40, 50); win.dispatchEvent(new Event('dragstart')); await sleep(5); };
  for (const [after, held, goOn] of [
    ['our own drag', async () => sleep(MENU_MS + 40), () => { const release = ownFinger(doc as never); send('pointermove', row, 40, 90); release(); }],
    ['lifted before the menu', async () => { await sleep(MENU_MS - 100); await lift(); }, () => over(40, 90)],
    ['lifted after the menu', async () => { await sleep(MENU_MS + 40); await lift(); }, () => over(40, 90)],
  ] as const) {
    row.menus = 0;
    send('pointerdown', row, 40, 50);
    await held();
    assert.equal(row.menus, 1, after);
    const menu = await act(() => create(createElement(Open, { name: 'menu' })));
    closed = []; // the press itself closed what it was outside of
    over(42, 51);
    assert.deepEqual(closed, [], 'a finger that rests keeps it');
    goOn();
    assert.deepEqual(closed, ['menu'], `${after}: the menu, and nothing that was open before it`);
    await act(() => menu.unmount());
  }
  row.menus = 0;
  send('pointerdown', row, 0, 0, 'mouse');
  closed = [];
  win.dispatchEvent(new Event('dragstart'));
  over(60, 60);
  await sleep(5);
  assert.deepEqual([row.menus, closed], [0, []], 'a mouse drags as it did');
  await act(() => under.unmount());
  away();
});
