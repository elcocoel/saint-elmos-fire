// The person's mouse, finger and keys over the picture, as the page gets them.
import { appleKeyboard } from '@elmo/ui/client-platform';

export type Held = Pick<MouseEvent, 'altKey' | 'ctrlKey' | 'metaKey' | 'shiftKey'>;
export const heldKeys = (event: Held): number =>
  (event.altKey ? 1 : 0) | (event.ctrlKey ? 2 : 0) | (event.metaKey ? 4 : 0) | (event.shiftKey ? 8 : 0);

const BUTTONS = ['left', 'middle', 'right'];
export const buttonOf = (event: MouseEvent): string => BUTTONS[event.button] ?? 'none';

/** Where on the picture, 0 to 1. A drag may leave it. */
export function placeOn(canvas: HTMLElement, event: { clientX: number; clientY: number }): { x: number; y: number } {
  const box = canvas.getBoundingClientRect();
  return { x: (event.clientX - box.left) / (box.width || 1), y: (event.clientY - box.top) / (box.height || 1) };
}

const LINE = 40; // px a wheel's line is, as Chromium's own
/** How far a wheel turned, in px. */
export function turnOf(event: WheelEvent, page: number): { dx: number; dy: number } {
  const unit = event.deltaMode === 1 ? LINE : event.deltaMode === 2 ? page : 1;
  return { dx: event.deltaX * unit, dy: event.deltaY * unit };
}

export type KeyAct =
  | { act: 'send'; key: Record<string, unknown> }
  | { act: 'copy' | 'cut' | 'back' | 'forward' | 'reload' | 'anew' | 'address' | 'larger' | 'smaller' | 'plain' }
  /** The window's own or the system's (full screen, quit, hide): nothing here takes it from them. */
  | { act: 'window' }
  /** An input method, a dead key, a paste: the field gets it, and the page hears what comes of it. */
  | { act: 'field' };

/** The keys a window keeps in every browser, whatever page is in it. */
function ofTheWindow(event: KeyboardEvent, apple: boolean): boolean {
  if (!apple) return event.key === 'F11' || (event.altKey && !event.ctrlKey && (event.key === 'F4' || event.key === ' '));
  if (!event.metaKey) return false;
  if (event.ctrlKey) return ['KeyF', 'Space'].includes(event.code); // full screen, the emoji list
  return event.altKey ? ['KeyH', 'KeyN'].includes(event.code) : ['q', 'h', 'm', '`'].includes(event.key.toLowerCase());
}

/** What a key does here: the browser's own keys, as in any browser; every other goes to the page. */
export function readKey(event: KeyboardEvent, apple = appleKeyboard()): KeyAct {
  if (event.isComposing || event.keyCode === 229 || ['Dead', 'Process', 'Unidentified'].includes(event.key)) return { act: 'field' };
  if (ofTheWindow(event, apple)) return { act: 'window' };
  const chord = apple ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
  const letter = event.key.toLowerCase();
  if (chord && !event.altKey) {
    if (letter === 'v') return { act: 'field' };
    if (!event.shiftKey && letter === 'c') return { act: 'copy' };
    if (!event.shiftKey && letter === 'x') return { act: 'cut' };
    if (letter === 'r') return { act: event.shiftKey ? 'anew' : 'reload' };
    if (letter === 'l') return { act: 'address' };
    if (event.key === '=' || event.key === '+') return { act: 'larger' };
    if (event.key === '-') return { act: 'smaller' };
    if (event.key === '0') return { act: 'plain' };
    if (apple && event.key === '[') return { act: 'back' };
    if (apple && event.key === ']') return { act: 'forward' };
  }
  if (!apple && event.altKey && !event.ctrlKey) {
    if (event.key === 'ArrowLeft') return { act: 'back' };
    if (event.key === 'ArrowRight') return { act: 'forward' };
    if (letter === 'd') return { act: 'address' };
  } else if (!apple) { // Windows' and Linux's second keys for the same things
    if (event.key === 'F5') return { act: event.ctrlKey || event.shiftKey ? 'anew' : 'reload' };
    if (event.key === 'Insert' && event.shiftKey && !event.ctrlKey) return { act: 'field' };
    if (event.key === 'Insert' && event.ctrlKey && !event.shiftKey) return { act: 'copy' };
    if (event.key === 'Delete' && event.shiftKey && !event.ctrlKey) return { act: 'cut' };
  }
  const graph = event.getModifierState?.('AltGraph') ?? false; // Windows says Ctrl+Alt for it, and it types a letter
  const types = event.key.length === 1 && (graph || (!event.ctrlKey && !event.metaKey));
  const text = event.key === 'Enter' ? '\r' : types ? event.key : '';
  return { act: 'send', key: { k: 'down', key: event.key, code: event.code, n: event.keyCode, at: event.location, text,
    m: graph ? heldKeys({ altKey: false, ctrlKey: false, metaKey: false, shiftKey: event.shiftKey }) : heldKeys(event),
    ...(event.repeat ? { again: true } : {}) } };
}

export const ZOOMS = [0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3];
export function stepZoom(zoom: number, by: 1 | -1): number {
  const next = by > 0 ? ZOOMS.find((step) => step > zoom + 0.001) : [...ZOOMS].reverse().find((step) => step < zoom - 0.001);
  return next ?? zoom;
}

/** A pasted picture or file, as the page's own paste gets it. */
export async function carried(file: File): Promise<{ name: string; type: string; data: string }> {
  const url = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
  return { name: file.name || 'image.png', type: file.type, data: url.slice(url.indexOf(',') + 1) };
}
