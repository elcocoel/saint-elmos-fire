// fire (new): a finger has no hover.
//
// What opens when a pointer rests on a thing (a bot's card, a tooltip) is for a pointer that can leave it again: a
// mouse, a pen, a trackpad's. A finger that rests is a hold (finger-hold.ts). And iOS makes up a mouse for a finger:
// about a second after a finger's drag has ended, it sends that mouse's "pointerover" where the finger left and never a
// "pointerout", so what it opened stayed for good. Such a mouse never presses and never moves; a real one counts again
// as soon as it does either.
//
//   onPointerEnter={(event) => { if (hovers(event)) show(); }}
//
// And what a hover shows in a stylesheet waits, for a finger, where iOS still sends its tap's click (finger-hover.css).
import './finger-hover.css';

let byFinger = false;
let watching = false;
let listening: Window | null = null;

const moved = (event: PointerEvent) => { if (event.pointerType !== 'touch') real(); };

/** A mouse, a pen or a trackpad is in use. */
function real(): void {
  byFinger = false;
  if (!watching) return;
  watching = false;
  window.removeEventListener('pointermove', moved, true);
}

function pressed(event: PointerEvent): void {
  if (event.pointerType !== 'touch') return real();
  byFinger = true;
  // Its move is listened for only on a device that says it has a pointer that hovers beside the finger (an iPad with a
  // trackpad, a touch laptop), and only until it comes: on an iPhone nothing runs on a move.
  if (watching || typeof window.matchMedia !== 'function' || !window.matchMedia('(any-hover: hover)').matches) return;
  watching = true;
  window.addEventListener('pointermove', moved, { capture: true, passive: true });
}

function listen(): void {
  if (typeof window === 'undefined' || typeof window.addEventListener !== 'function' || listening === window) return;
  window.addEventListener('pointerdown', pressed, true);
  listening = window;
}
listen();

/** Is this the pointer of something that hovers? Never a finger, nor the mouse iOS makes up after one. */
export function hovers(event: Readonly<{ pointerType?: string }>): boolean {
  return event.pointerType !== 'touch' && !byFinger;
}
