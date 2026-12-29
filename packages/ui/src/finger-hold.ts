// fire (new): what a finger that rests does, the same everywhere. Apple's Human Interface Guidelines, Gestures:
// "Open a context menu: Touch and hold", "Drag: Touch and hold, then drag".
//
//   0 ms     the finger is down. A swipe from here on scrolls, as on any list.
//   250 ms   what can be dragged is lifted (LIFT_MS): it follows the finger from now on, and nothing scrolls.
//   500 ms   the finger hasn't moved: the element's own menu opens (MENU_MS), the one a right-click opens.
//   after    moving on with a lifted thing closes the menu and drags it; letting go leaves the menu open.
//
// A finger that leaves before the menu, where it came down, tapped: the browser's own click. A surface that keeps its
// touches for itself (a terminal's screen scrolls with them) gets no click, and hears the tap through `fingerTap`.
//
// One gesture for the drags: `fingerLift` for a drag written with pointer events, `ownFinger` for one with a sensor of its
// own (the tabs' and rows', tab-drag-pointer-sensor.ts, whose touch code of 6 December this is). One for the menus:
// `installFingerMenus`, once per window, sends the right-click's own event ("contextmenu") to the element under the
// finger, so every menu opens from its own handler. iOS sends none itself. A mouse and a pen are left alone.
//
// What a finger holds wears `FINGER_HOLD`, so iOS neither selects its text nor shows its own link and picture menus.
import { dismissMark, dismissSince } from './dismiss';
import './finger-hold.css';

/** The hold that lifts what can be dragged. */
export const LIFT_MS = 250;
/** How far a finger may wander while it holds; further is a swipe, which is the browser's. */
export const HOLD_SLOP_PX = 8;
/** The hold that opens the menu. */
export const MENU_MS = 500;
/** On every element a finger holds, to drag it or for its menu (finger-hold.css). */
export const FINGER_HOLD = { 'data-finger-hold': '' } as const;

type At = Readonly<{ clientX: number; clientY: number }>;
const far = (a: At, b: At) => Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) > HOLD_SLOP_PX;

function noop(): void {}

/** iOS honours preventDefault in a touchmove listener added mid-gesture only while some non-passive touchmove listener
 *  was already on the window when the touch began (dnd-kit's TouchSensor does the same). */
export function readyForFingers(): () => void {
  window.addEventListener('touchmove', noop, { capture: false, passive: false });
  return () => window.removeEventListener('touchmove', noop);
}

let lifted = 0;

const LIFTS_OFF = ['pointerup', 'pointercancel', 'touchend', 'touchcancel'] as const;

/** Is this another finger's event, with the one that lifted still down? iOS says "pointerup" for a second finger the
 *  moment it lands. A touch event names no finger a pointer knows: it counts once no finger is left. */
function anothers(event: Event, finger: number | undefined): boolean {
  if (finger === undefined) return false;
  const { pointerId, touches } = event as Partial<Pick<PointerEvent, 'pointerId'> & Pick<TouchEvent, 'touches'>>;
  return pointerId !== undefined ? pointerId !== finger : !!touches?.length;
}

/** From the lift on, the finger's moves are the drag's: the browser takes no scroll from them, so no pointercancel half
 *  way. The answer gives the finger back; the finger leaving does too, whatever became of the drag. With the finger's
 *  pointer named, another finger coming or going is not this one leaving. */
export function ownFinger(doc: Document = document, finger?: number): () => void {
  const keep = (event: Event) => { if (event.cancelable) event.preventDefault(); };
  doc.addEventListener('touchmove', keep, { passive: false });
  lifted += 1;
  // What the drag draws under the finger from here on (a copy of the tab) is text like any other, and iOS reads what
  // lies under a resting finger before the menu opens: nothing is selectable while a thing is lifted (finger-hold.css).
  doc.documentElement.setAttribute('data-finger-lift', '');
  let over = false;
  const release = () => {
    if (over) return;
    over = true;
    lifted -= 1;
    if (!lifted) doc.documentElement.removeAttribute('data-finger-lift');
    doc.removeEventListener('touchmove', keep);
    for (const type of LIFTS_OFF) window.removeEventListener(type, left);
  };
  const left = (event: Event) => { if (!anothers(event, finger)) release(); };
  for (const type of LIFTS_OFF) window.addEventListener(type, left);
  return release;
}

export type FingerLift = Readonly<{
  /** May this move drag the thing? A mouse and a pen: always. A finger: once it is lifted. */
  carries: (at: At) => boolean;
  /** The press is over, however it ended. */
  end: () => void;
}>;

/** One press on something that can be dragged, from its pointerdown. */
export function fingerLift(down: At & Readonly<{ pointerType?: string; pointerId?: number }>, doc: Document = document): FingerLift {
  if (down.pointerType !== 'touch') return { carries: () => true, end: noop };
  let state: 'waits' | 'lifted' | 'gone' = 'waits';
  let release = noop;
  const timer = setTimeout(() => { state = 'lifted'; release = ownFinger(doc, down.pointerId); }, LIFT_MS);
  const end = () => { clearTimeout(timer); state = 'gone'; release(); };
  return {
    carries: (at) => {
      if (state === 'waits' && far(down, at)) end(); // a swipe
      return state === 'lifted';
    },
    end,
  };
}

/** A press on an edge or a divider: its at once, no hold. For a finger it is a lifted thing from the press on: nothing
 *  scrolls, and iOS finds no text to select, under this finger or between it and a second one that lands meanwhile.
 *  The answer ends it; the finger leaving does too. */
export function fingerEdge(down: Readonly<{ pointerType?: string; pointerId?: number }>, doc?: Document): () => void {
  return down.pointerType === 'touch' ? ownFinger(doc, down.pointerId) : noop;
}

/** A finger's tap on a surface that keeps its touches, so that the browser sends it no click: down and up again before
 *  the menu's hold, where it came down, alone. `tapped` runs inside the touch, the one moment iOS brings its keyboard
 *  to what then takes the cursor. A swipe, a hold, a second finger, a mouse and a pen are not taps. The answer ends it. */
export function fingerTap(on: Pick<EventTarget, 'addEventListener' | 'removeEventListener'>, tapped: () => void): () => void {
  let down: (At & { id: number; since: number }) | null = null;
  const press = (event: Event) => {
    const { pointerType, isPrimary, pointerId, clientX, clientY, timeStamp } = event as PointerEvent;
    // iOS names the first finger down the primary one: a second finger ends the tap, its own "pointerup" included.
    down = pointerType === 'touch' && isPrimary ? { id: pointerId, clientX, clientY, since: timeStamp } : null;
  };
  const lift = (event: Event) => {
    const from = down;
    const up = event as PointerEvent;
    down = null;
    if (from && up.pointerId === from.id && up.timeStamp - from.since < MENU_MS && !far(from, up)) tapped();
  };
  const gone = () => { down = null; };
  on.addEventListener('pointerdown', press);
  on.addEventListener('pointerup', lift);
  on.addEventListener('pointercancel', gone);
  return () => {
    on.removeEventListener('pointerdown', press);
    on.removeEventListener('pointerup', lift);
    on.removeEventListener('pointercancel', gone);
  };
}

const sent = new WeakSet<Event>();
/** Did a held finger ask for this menu (and not a right-click)? */
export function askedByFinger(event: object): boolean {
  return sent.has(((event as { nativeEvent?: Event }).nativeEvent ?? event) as Event);
}

/** The click iOS still sends as the finger leaves the menu it opened is nobody's. */
function swallowClick(): void {
  const stop = (event: Event) => { if (!event.isTrusted) return; done(); event.preventDefault(); event.stopImmediatePropagation(); };
  const done = () => { clearTimeout(timer); window.removeEventListener('click', stop, true); window.removeEventListener('pointerdown', done, true); };
  const timer = setTimeout(done, 700);
  window.addEventListener('click', stop, true);
  window.addEventListener('pointerdown', done, true);
}

/** What a finger may be put down in to type or to select, wherever in it. */
const OWN_TEXT = 'input, textarea, [contenteditable]';

/** Is this an empty part of a side panel? iOS answers a finger that rests where no text is with the nearest it finds: a
 *  whole panel's, or the words of the chat behind it. On words it is their own selection, as anywhere. */
function emptyPanel(target: Element, { clientX, clientY }: At): boolean {
  if (!target.closest('aside') || target.closest(OWN_TEXT) || !document.caretRangeFromPoint) return false;
  const near = document.caretRangeFromPoint(clientX, clientY);
  if (near?.startContainer.nodeType !== Node.TEXT_NODE) return true;
  const { startContainer: words, startOffset: at } = near;
  near.setStart(words, Math.max(0, at - 1));
  near.setEnd(words, Math.min((words as Text).length, at + 1));
  return ![...near.getClientRects()].some((box) => clientX >= box.left - HOLD_SLOP_PX && clientX <= box.right + HOLD_SLOP_PX
    && clientY >= box.top - HOLD_SLOP_PX && clientY <= box.bottom + HOLD_SLOP_PX);
}

type Hold = At & { target: Element; id: number; timer: ReturnType<typeof setTimeout>; open: number | null };

/** Menus by a held finger, for the whole window. Once per window; the answer takes it away. */
export function installFingerMenus(): () => void {
  let hold: Hold | null = null;
  // This touch, for a drag of the browser's own (files, bots, board cards). iOS lifts such a thing under a finger that
  // rests, says "dragstart" and takes the touch away, all before the finger has moved.
  let press: (At & { target: Element; menu: number | null }) | null = null;
  const drop = () => { if (hold) clearTimeout(hold.timer); hold = null; };
  const letSelect = () => document.documentElement.removeAttribute('data-finger-menu');

  const ask = () => {
    if (!press || press.menu !== null) return;
    const { clientX, clientY } = press;
    const target = press.target.isConnected ? press.target : document.elementFromPoint(clientX, clientY);
    if (!target) return;
    const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, composed: true, view: window, button: 2, clientX, clientY });
    sent.add(event);
    // A handler that opens a menu prevents the browser's own. Read as the event leaves the page: on the window, a lifted
    // tab's sensor prevents every one of them.
    let taken: boolean | null = null;
    const read = (seen: Event) => { if (seen === event) taken = seen.defaultPrevented; };
    document.addEventListener('contextmenu', read);
    const mark = dismissMark();
    const empty = emptyPanel(target, press);
    // The menu opens under the finger, and iOS looks for text to select there at the same moment (finger-hold.css).
    document.documentElement.setAttribute('data-finger-menu', '');
    target.dispatchEvent(event);
    document.removeEventListener('contextmenu', read);
    if (!(taken ?? event.defaultPrevented)) return empty ? undefined : letSelect();
    press.menu = mark;
    if (hold) hold.open = mark;
  };
  const down = (event: PointerEvent) => {
    drop();
    letSelect();
    press = null;
    if (event.pointerType !== 'touch' || !event.isPrimary || !(event.target instanceof Element)) return;
    press = { target: event.target, clientX: event.clientX, clientY: event.clientY, menu: null };
    hold = { target: event.target, id: event.pointerId, clientX: event.clientX, clientY: event.clientY, open: null, timer: setTimeout(ask, MENU_MS) };
  };
  const move = (event: PointerEvent) => {
    if (!hold || event.pointerId !== hold.id || !far(hold, event)) return;
    if (hold.open === null) { press = null; return drop(); }
    if (!lifted) return; // nothing to drag: the menu stays while the finger is down
    dismissSince(hold.open);
    drop();
  };
  const up = (event: PointerEvent) => {
    letSelect();
    if (!hold || event.pointerId !== hold.id) return;
    if (hold.open !== null) swallowClick();
    drop();
  };
  const cancel = (event: PointerEvent) => { letSelect(); if (event.pointerId === hold?.id) drop(); };
  // The browser lifted it: the finger has rested, so its menu opens now. Moving on closes the menu and drags.
  const lift = () => { drop(); setTimeout(ask); };
  const dragged = (event: DragEvent) => {
    if (!press || !far(press, event)) return;
    if (press.menu !== null) dismissSince(press.menu);
    press = null;
  };
  // A browser that opens menus for a finger by itself (Windows, Android) opens one, not two.
  const own = (event: Event) => {
    if (!press || !event.isTrusted) return;
    if (press.menu === null) { drop(); press = null; return; }
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  const still = (event: Event) => { if (hold?.open != null && event.cancelable) event.preventDefault(); };

  const unready = readyForFingers();
  window.addEventListener('pointerdown', down, true);
  window.addEventListener('pointermove', move, { capture: true, passive: true });
  window.addEventListener('pointerup', up, true);
  window.addEventListener('pointercancel', cancel, true);
  window.addEventListener('dragstart', lift, true);
  window.addEventListener('dragover', dragged, { capture: true, passive: true });
  window.addEventListener('contextmenu', own, true);
  window.addEventListener('touchmove', still, { capture: true, passive: false });
  return () => {
    drop();
    letSelect();
    unready();
    window.removeEventListener('pointerdown', down, true);
    window.removeEventListener('pointermove', move, true);
    window.removeEventListener('pointerup', up, true);
    window.removeEventListener('pointercancel', cancel, true);
    window.removeEventListener('dragstart', lift, true);
    window.removeEventListener('dragover', dragged, true);
    window.removeEventListener('contextmenu', own, true);
    window.removeEventListener('touchmove', still, true);
  };
}
