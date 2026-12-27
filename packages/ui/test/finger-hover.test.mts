// A finger has no hover (packages/ui/src/finger-hover.ts): what opens when a pointer rests on a thing opens for a mouse,
// a pen or a trackpad, never for a finger, and never for the mouse iOS makes up about a second after a finger's drag has
// ended. That one sent "pointerover" where the finger left and nothing after it, so a bot's card stayed open for good.
import assert from 'node:assert/strict';
import test from 'node:test';

const scope = globalThis as Record<string, unknown>;
class Win extends EventTarget {
  hoverToo = false; // an iPad with a trackpad, a touch laptop
  moveListeners = 0;
  matchMedia = (query: string) => ({ matches: query === '(any-hover: hover)' && this.hoverToo });
  addEventListener(type: string, ...rest: [EventListener, unknown?]) { if (type === 'pointermove') this.moveListeners += 1; super.addEventListener(type, ...rest as [EventListener]); }
  removeEventListener(type: string, ...rest: [EventListener, unknown?]) { if (type === 'pointermove') this.moveListeners -= 1; super.removeEventListener(type, ...rest as [EventListener]); }
}
const win = new Win();
scope.window = win;
const { hovers } = await import('../src/finger-hover.ts');
const send = (type: string, pointerType: string) => win.dispatchEvent(Object.assign(new Event(type), { pointerType }));

test('a mouse, a pen and a trackpad hover; a finger never', () => {
  assert.equal(hovers({ pointerType: 'mouse' }), true);
  assert.equal(hovers({ pointerType: 'pen' }), true);
  assert.equal(hovers({ pointerType: 'touch' }), false);
  send('pointerdown', 'touch');
  assert.equal(hovers({ pointerType: 'touch' }), false, 'a finger that rests on a row to drag it');
});

test('the mouse iOS makes up after a finger\'s drag hovers over nothing', () => {
  send('pointerdown', 'touch');
  send('pointercancel', 'touch'); // iOS lifts the row and takes the touch; the drag goes on and ends without pointer events
  assert.equal(hovers({ pointerType: 'mouse' }), false, 'its pointerover, a second after the drop');
  assert.equal(win.moveListeners, 0, 'an iPhone: nothing runs on a move');
  send('pointermove', 'mouse');
  assert.equal(hovers({ pointerType: 'mouse' }), false, 'no device there that hovers');
});

test('a real mouse counts again once it presses, or moves where the device has one beside the finger', () => {
  send('pointerdown', 'touch');
  send('pointerdown', 'mouse');
  assert.equal(hovers({ pointerType: 'mouse' }), true, 'it pressed');
  win.hoverToo = true;
  send('pointerdown', 'touch');
  assert.equal(win.moveListeners, 1);
  send('pointermove', 'touch');
  assert.equal(hovers({ pointerType: 'mouse' }), false, 'the finger\'s own moves are no mouse');
  send('pointerdown', 'touch');
  assert.equal(win.moveListeners, 1, 'listened for once');
  send('pointermove', 'mouse');
  assert.equal(hovers({ pointerType: 'mouse' }), true, 'it moved');
  assert.equal(win.moveListeners, 0, 'and nothing runs on a move after that');
});
