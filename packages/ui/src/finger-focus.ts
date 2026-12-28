// fire (new): a text field a finger opens takes the cursor inside the touch itself.
//
// iOS brings its keyboard only for a field that gets the cursor while the tap that asked for it is still being handled.
// One frame later, or once the engine has answered, the field has the cursor and there is no keyboard. A mouse or a key
// keeps the wait each field had (a menu closes first, a form draws first).
//
//   focusOpened(() => input.focus())            // the field is there: now for a finger, a frame later for the rest
//   const letGo = holdKeyboard()                // the field comes after an answer: the keyboard comes with the tap and
//                                               // waits for it; letGo() when no field is coming after all

let finger = false;
/** The modal dialog the finger pressed in, if any: while it is open nothing outside it takes the cursor. */
let within: Element | null = null;
let listening: Window | null = null;

function listen(): void {
  if (typeof window === 'undefined' || typeof window.addEventListener !== 'function' || listening === window) return;
  window.addEventListener('pointerdown', (event) => {
    finger = event.pointerType === 'touch';
    within = finger ? (event.target as Partial<Element> | null)?.closest?.('dialog:modal') ?? null : null;
  }, true);
  window.addEventListener('keydown', () => { finger = false; }, true);
  listening = window;
}
listen();

/** Did a finger make the last press (not a mouse, a pen or a key)? */
export function pressedByFinger(): boolean {
  return finger;
}

/** Give a field that just opened the cursor: at once for a finger, a frame later otherwise. The frame, to cancel it. */
export function focusOpened(focus: () => void): number | null {
  if (finger || typeof requestAnimationFrame !== 'function') { focus(); return null; }
  return requestAnimationFrame(focus);
}

/** Does a finger's keyboard wait for its field (holdKeyboard)? */
export function keyboardWaits(): boolean {
  return !!document.querySelector?.('[data-keyboard-hold]');
}

/** How long the keyboard waits for a field that never comes. */
const HOLD_MS = 8000;

/** Called in the tap of a finger, when its field opens only after an answer: the keyboard comes now and passes to the
 *  field when that takes the cursor. Nothing happens for a mouse or a key. The answer lets the keyboard go. A tap inside
 *  a modal dialog keeps the keyboard in that dialog. */
export function holdKeyboard(): () => void {
  if (!finger || typeof document === 'undefined') return () => {};
  const waiting = document.createElement('input');
  waiting.type = 'text';
  waiting.tabIndex = -1;
  waiting.setAttribute('aria-hidden', 'true');
  waiting.setAttribute('data-keyboard-hold', '');
  // Nothing to see, where the user is looking (iOS scrolls to a field it can't see), at a size iOS doesn't zoom to.
  waiting.style.cssText = 'position:fixed;inset-block-start:50%;inset-inline-start:0;width:1px;height:1px;padding:0;border:0;opacity:0;font-size:16px;pointer-events:none'; // ui-gate-ok: a hidden field, drawn nowhere
  const gone = () => { clearTimeout(timer); waiting.remove(); };
  const timer = setTimeout(gone, HOLD_MS);
  waiting.addEventListener('blur', gone);
  (within?.isConnected ? within : document.body).append(waiting);
  waiting.focus({ preventScroll: true });
  return gone;
}
