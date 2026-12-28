// A field a finger opens takes the cursor inside the touch (iOS brings its keyboard only then); a mouse or a key keeps
// the frame's wait (packages/ui/src/finger-focus.ts).
import assert from 'node:assert/strict';
import test from 'node:test';

const scope = globalThis as Record<string, unknown>;
const win = new EventTarget();
scope.window = win;
const frames: (() => void)[] = [];
scope.requestAnimationFrame = (run: () => void) => frames.push(run);

let active: Field | null = null;
class Field extends EventTarget {
  style = { cssText: '' }; type = ''; tabIndex = 0; there = false; marks = new Set<string>();
  setAttribute(name: string) { this.marks.add(name); }
  focus() { const was = active; active = this; if (was && was !== this) was.dispatchEvent(new Event('blur')); }
  remove() { this.there = false; if (active === this) active = null; }
}
const made: Field[] = [];
scope.document = {
  createElement: () => { const field = new Field(); made.push(field); return field; },
  body: { append: (field: Field) => { field.there = true; } },
  querySelector: (selector: string) => made.find((field) => field.there && field.marks.has(selector.slice(1, -1))) ?? null,
};
const { focusOpened, holdKeyboard, keyboardWaits, pressedByFinger } = await import('../src/finger-focus.ts');
const press = (pointerType: string) => win.dispatchEvent(Object.assign(new Event('pointerdown'), { pointerType }));

test('a finger: the field has the cursor before the tap is over', () => {
  press('touch');
  let focused = 0;
  assert.equal(focusOpened(() => { focused += 1; }), null);
  assert.equal(focused, 1);
  assert.equal(frames.length, 0);
});

test('a mouse, a pen and a key keep the frame between the press and the cursor', () => {
  for (const by of [() => press('mouse'), () => press('pen'), () => { press('touch'); win.dispatchEvent(new Event('keydown')); }]) {
    by();
    let focused = 0;
    assert.equal(typeof focusOpened(() => { focused += 1; }), 'number');
    assert.equal(focused, 0, 'not yet');
    frames.pop()!();
    assert.equal(focused, 1);
    assert.equal(pressedByFinger(), false);
  }
});

test('a field that comes after an answer: the keyboard comes with the tap and passes to it', () => {
  press('mouse');
  holdKeyboard();
  assert.equal(made.length, 0, 'nothing for a mouse');
  press('touch');
  holdKeyboard();
  const [waiting] = made;
  assert.equal(active, waiting, 'held within the tap');
  const real = new Field();
  real.focus();
  assert.equal(active, real);
  assert.equal(waiting.there, false, 'and gone once the field has it');
  const letGo = holdKeyboard();
  letGo();
  assert.equal(active, null, 'no field is coming: the keyboard goes');
});

test('a field that is not ready can see that the keyboard waits for it', () => {
  assert.equal(keyboardWaits(), false);
  press('touch');
  const letGo = holdKeyboard();
  assert.equal(keyboardWaits(), true);
  new Field().focus();
  assert.equal(keyboardWaits(), false, 'the field took it');
  letGo();
});

test('a tap inside a modal dialog: the keyboard is held in that dialog, where a field may take the cursor', () => {
  // Everything outside an open modal dialog takes no cursor, the waiting field in the page's body included: the
  // terminal's find bar in the Floating Workspace opened with no keyboard.
  const inside: Field[] = [];
  const dialog = { isConnected: true, append: (field: Field) => { field.there = true; inside.push(field); } };
  const button = { closest: (selector: string) => (selector === 'dialog:modal' ? dialog : null) };
  const pressOn = (target: object, pointerType: string) => {
    const event = Object.assign(new Event('pointerdown'), { pointerType });
    Object.defineProperty(event, 'target', { value: target });
    win.dispatchEvent(event);
  };
  pressOn(button, 'touch');
  const letGo = holdKeyboard();
  assert.equal(inside.length, 1, 'in the dialog');
  assert.equal(active, inside[0]);
  letGo();
  dialog.isConnected = false;
  holdKeyboard()();
  assert.equal(inside.length, 1, 'a dialog that closed meanwhile holds nothing');
  press('touch');
  holdKeyboard()();
  assert.equal(inside.length, 1, 'a tap on the page: in its body, as before');
});
