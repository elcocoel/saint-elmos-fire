// Where the keyboard is, as a place rather than an element: a chat's tab, or
// something in a pane (its composer, a terminal, a button), named by the chat in front of that pane and the kind of
// element it is. An agent's change redraws the composer and the tabs, so the element the keyboard was in is gone after
// undo; the place is still there. bridge.ts notes the place when an agent's call begins; the door's undo puts it back.

/** null: the keyboard was nowhere (the page itself). */
export type KeyboardPlace =
  | { tab: string }
  | { chat: string | null; pane: string | null; what: string; index: number };

const PANE = '[data-tab-group-id]';
const FRONT_TAB = '[role="tab"][aria-selected="true"]';

/** A selector for the kind of element: its tag with what names it (role, label, test id, name, type), else its first class. */
function kindOf(el: Element): string {
  const tag = el.tagName.toLowerCase();
  const named = ['role', 'aria-label', 'data-testid', 'name', 'type']
    .map((attr) => (el.getAttribute(attr) ? `[${attr}="${cssEscape(el.getAttribute(attr)!)}"]` : ''))
    .join('');
  if (named) return `${tag}${named}`;
  const first = el.classList?.[0];
  return first ? `${tag}.${cssEscape(first)}` : tag;
}

function cssEscape(value: string): string {
  return typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(value) : value.replace(/["\\]/g, '\\$&');
}

/** Where the keyboard is now; null when it is nowhere. */
export function keyboardPlace(doc: Document | undefined = typeof document === 'undefined' ? undefined : document): KeyboardPlace | null {
  const el = doc?.activeElement;
  if (!doc || !el || el === doc.body || el === doc.documentElement) return null;
  const tab = el.closest('[data-tab-id]');
  if (tab && el.closest('[role="tab"]') === tab) return { tab: tab.getAttribute('data-tab-id')! };
  const pane = el.closest(PANE);
  const scope: ParentNode = pane ?? doc;
  const what = kindOf(el);
  const index = Math.max(0, [...scope.querySelectorAll(what)].indexOf(el));
  return {
    chat: pane?.querySelector(FRONT_TAB)?.getAttribute('data-tab-id') ?? null,
    pane: pane?.getAttribute('data-tab-group-id') ?? null,
    what,
    index,
  };
}

/** The element at that place now, if it is there. */
export function elementAt(place: KeyboardPlace, doc: Document = document): HTMLElement | null {
  if ('tab' in place) return doc.querySelector<HTMLElement>(`[data-tab-id="${cssEscape(place.tab)}"][role="tab"]`);
  let scope: ParentNode | null = doc;
  if (place.chat || place.pane) {
    // the pane with that chat in front (the panes may have been redrawn with other ids), else the pane by its id
    const byChat = place.chat ? [...doc.querySelectorAll(PANE)].find((pane) => pane.querySelector(FRONT_TAB)?.getAttribute('data-tab-id') === place.chat) : undefined;
    scope = byChat ?? (place.pane ? doc.querySelector(`${PANE}[data-tab-group-id="${cssEscape(place.pane)}"]`) : null);
  }
  if (!scope) return null;
  const found = [...scope.querySelectorAll<HTMLElement>(place.what)];
  return found[place.index] ?? found[0] ?? null;
}

/** The next frame, or 100 ms when the page draws none (a hidden window): an undo never waits for the window to show. */
const frame = () => new Promise<void>((resolve) => {
  const timer = setTimeout(resolve, 100);
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => { clearTimeout(timer); resolve(); });
});

/** Puts the keyboard back at `place` once what was put back has drawn (a pane or composer comes back a moment later), or
 *  nowhere when the place was nowhere or doesn't come back. */
export async function putKeyboardAt(place: KeyboardPlace | null, waitMs = 1_500): Promise<void> {
  if (typeof document === 'undefined') return;
  await frame();
  await frame();
  if (!place) {
    if (document.activeElement instanceof HTMLElement && document.activeElement !== document.body) document.activeElement.blur();
    return;
  }
  let placed: HTMLElement | null = null;
  for (let waited = 0; waited <= waitMs; waited += 50) {
    const el = elementAt(place);
    if (el && el.isConnected) {
      if (document.activeElement !== el) el.focus({ preventScroll: true });
      placed = el;
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  if (!placed) {
    if (document.activeElement instanceof HTMLElement && document.activeElement !== document.body) document.activeElement.blur();
    return;
  }
  // A chat in front again can be drawn once more a moment later (its composer, its tab): while the keyboard falls to
  // nowhere that way, it goes to the place's new element. Anywhere else (the user moved it) it stays.
  for (let waited = 0; waited < 1_000; waited += 50) {
    await new Promise((resolve) => setTimeout(resolve, 50));
    const now = document.activeElement;
    if (now && now !== document.body && now !== document.documentElement) continue;
    const el = elementAt(place);
    if (el && el.isConnected) el.focus({ preventScroll: true });
  }
}
