// fire: on a phone the first tap on Send, Stop, Attach, the model or the voice is theirs.
// There the voice controls and the voice bar step aside while the message box has the cursor (composer-fit.css) and come
// back as it lets go. A finger's press took the cursor away from the box, so the box moved before the finger was up, the
// button was no longer under it, and the browser dropped the tap. The box now keeps the cursor until the tap has been
// taken, and lets it go then, as it always did: a list the tap opens finds the box in its place at rest. A mouse presses
// as before. The ring needs none of this: it is one of the voice controls, so a tap can't find it while the box moves.

const BUTTONS = '.se-composer-send, .se-composer-turn-stop, .se-composer-attach button, .fm-model-trigger, .fm-voice-chip';

/** Holds for one message box: `form` with its text field. Returns the way to let go of it. */
export function keepFirstTap(form: HTMLElement, field: HTMLElement): () => void {
  let finger = false;
  let held = false;
  const pressed = (event: PointerEvent) => {
    finger = event.pointerType === 'touch';
    held = false;
  };
  const press = (event: MouseEvent) => {
    const button = (event.target as Element).closest?.<HTMLButtonElement>(BUTTONS);
    if (!finger || !button || button.disabled || document.activeElement !== field) return;
    event.preventDefault(); // the press doesn't take the cursor
    held = true;
  };
  const tapped = () => {
    if (held) field.blur();
    held = false;
  };
  form.addEventListener('pointerdown', pressed, true);
  form.addEventListener('mousedown', press);
  form.addEventListener('click', tapped);
  return () => {
    form.removeEventListener('pointerdown', pressed, true);
    form.removeEventListener('mousedown', press);
    form.removeEventListener('click', tapped);
  };
}
