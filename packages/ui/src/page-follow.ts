// The paired iPad's or iPhone's page follows the Mac's. Fire for iPad and iPhone loads Fire's page from the Mac once and
// keeps it (apps/ios FireScreen.swift); the Mac's own windows reload when an update changes the page
// (apps/mac ShellServices.applyUpdate), the app's never did, so an iPad left open kept the old page for days. Here the
// page asks the engine which page it serves now (GET /api/page; its own id is the `fire-page` meta the engine stamps into
// index.html, engine/fire_engine/app.py) on a return to the app and every minute while it shows, and once the two differ
// it reloads itself at a calm moment: on a return to the app, or after a minute untouched. Never while something holds
// the page: the microphone open, a message on its way or a turn working, a reply speaking (holdPage; the floor's view
// model holds it, packages/composer-voice/src/ChatFloor.tsx).
//
// What a reload keeps: the drafts (draft-keeper.ts, written on pagehide), the panes and the chats in them (the layout's
// and the split's stores), and, from here, each transcript's place when it was scrolled away from its newest row: the
// row at its top and that row's offset, put back once the row is drawn again.
import { fireApp } from './client-platform';

/** How often a page that shows asks the engine (a return to the app asks at once). */
export const FOLLOW_CHECK_MS = 60_000;
/** Untouched this long, the page reloads where it stands. */
export const FOLLOW_IDLE_MS = 60_000;
/** How long a kept place is looked for after the reload (the transcript loads its rows from the engine). */
export const PLACE_WAIT_MS = 10_000;
const PLACE_KEY = 'fire.page-follow.place.v1';

// ── holds ──────────────────────────────────────────────────────────────────────

const holds = new Set<object>();
const released = new Set<() => void>();

/** The page must not reload until the answer is called (the microphone open, a send on its way, a reply speaking). */
export function holdPage(): () => void {
  const hold = {};
  holds.add(hold);
  return () => {
    if (!holds.delete(hold) || holds.size) return;
    for (const listener of [...released]) listener();
  };
}

export function pageHeld(): boolean {
  return holds.size > 0;
}

/** `listener` once, when the last hold on the page goes; the answer forgets it before then. */
export function whenPageReleased(listener: () => void): () => void {
  const once = () => { released.delete(once); listener(); };
  released.add(once);
  return () => { released.delete(once); };
}

// ── the decision ───────────────────────────────────────────────────────────────

export type FollowTrigger = 'return' | 'tick' | 'released';

/** Reload now? Only with another page on the Mac, nothing holding this one, and a calm moment: a return to the app, or
 *  a page left untouched for FOLLOW_IDLE_MS. */
export function reloadNow(state: { own: string | null; served: string | null; held: boolean; trigger: FollowTrigger; idleMs: number }): boolean {
  if (!state.own || !state.served || state.own === state.served || state.held) return false;
  return state.trigger === 'return' || state.idleMs >= FOLLOW_IDLE_MS;
}

// ── the place in each transcript ──────────────────────────────────────────────

/** A transcript scrolled away from its newest row: the row at its top (data-rail-item) and how far below the top it
 *  sits. A transcript at its newest row keeps that by itself. */
export type KeptPlace = { row: string; offset: number };

const FOOT_PX = 4; // the slack the transcript's own follow allows a view "at the foot"

function scroller(row: Element): HTMLElement | null {
  for (let node = row.parentElement; node; node = node.parentElement) {
    const overflow = getComputedStyle(node).overflowY;
    if ((overflow === 'auto' || overflow === 'scroll') && node.scrollHeight > node.clientHeight) return node;
  }
  return null;
}

export function readPlaces(root: ParentNode = document): KeptPlace[] {
  const views = new Set<HTMLElement>();
  for (const row of root.querySelectorAll('[data-rail-item]')) {
    const view = scroller(row);
    if (view) views.add(view);
  }
  const places: KeptPlace[] = [];
  for (const view of views) {
    if (view.scrollHeight - view.scrollTop - view.clientHeight <= FOOT_PX) continue;
    const top = view.getBoundingClientRect().top;
    const row = [...view.querySelectorAll<HTMLElement>('[data-rail-item]')].find((item) => item.getBoundingClientRect().bottom > top);
    const id = row?.getAttribute('data-rail-item');
    if (row && id) places.push({ row: id, offset: row.getBoundingClientRect().top - top });
  }
  return places;
}

/** Put each kept row back where it was, again as the transcript grows, until the reader scrolls or PLACE_WAIT_MS ends. */
export function restorePlaces(places: readonly KeptPlace[], root: Document = document): () => void {
  if (!places.length) return () => {};
  let stopped = false;
  const touched = () => { stopped = true; };
  const events = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const;
  for (const name of events) root.addEventListener(name, touched, { capture: true, passive: true });
  const place = () => {
    for (const kept of places) {
      const row = root.querySelector<HTMLElement>(`[data-rail-item="${CSS.escape(kept.row)}"]`);
      const view = row && scroller(row);
      if (!row || !view) continue;
      const now = row.getBoundingClientRect().top - view.getBoundingClientRect().top;
      if (Math.abs(now - kept.offset) >= 1) view.scrollTop += now - kept.offset;
    }
  };
  const started = Date.now();
  let frame = 0;
  const step = () => {
    if (stopped || Date.now() - started > PLACE_WAIT_MS) return stop();
    place();
    frame = requestAnimationFrame(step);
  };
  const stop = () => {
    stopped = true;
    cancelAnimationFrame(frame);
    for (const name of events) root.removeEventListener(name, touched, { capture: true });
  };
  frame = requestAnimationFrame(step);
  return stop;
}

function takeKept(): KeptPlace[] {
  try {
    const raw = sessionStorage.getItem(PLACE_KEY);
    sessionStorage.removeItem(PLACE_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed)
      ? parsed.filter((p): p is KeptPlace => !!p && typeof p.row === 'string' && typeof p.offset === 'number')
      : [];
  } catch {
    return [];
  }
}

function keep(places: KeptPlace[]): void {
  try {
    sessionStorage.setItem(PLACE_KEY, JSON.stringify(places));
  } catch { /* storage blocked: the reload lands at each transcript's newest row */ }
}

// ── the follower ───────────────────────────────────────────────────────────────

export type FollowOptions = {
  /** The page's own id; default: the `fire-page` meta. */
  own?: string | null;
  /** The id the engine serves now. */
  served?: () => Promise<string | null>;
  reload?: () => void;
};

async function servedPage(): Promise<string | null> {
  const answer = await fetch('/api/page', { cache: 'no-store' }).catch(() => null);
  if (!answer?.ok) return null;
  const body = await answer.json().catch(() => null) as { page?: unknown } | null;
  return typeof body?.page === 'string' ? body.page : null;
}

/** A page that lost a part looks this soon whether the window went down, and asks this often whether Fire answers. */
export const PART_LOOK_MS = 100;
export const PART_RETRY_MS = 1_000;
/** A page reloaded for a lost part waits this long before it reloads for one again: the part may be missing, not out of reach. */
export const PART_AGAIN_MS = 60_000;
const PART_KEY = 'fire.page-follow.part.v1';
const PART_LOOKS = 5;

/** A part of the page (a panel, a viewer) loads when it is first opened. When it can't be (Fire is restarting, the
 *  Wi-Fi is gone), React takes the whole window down, and it stayed white. The page loads again once Fire answers,
 *  each transcript at its place. A window still drawn is left alone, so nothing said or typed is lost. */
export function recoverLostPart(options: Pick<FollowOptions, 'served' | 'reload'> = {}): () => void {
  if (typeof window === 'undefined') return () => {};
  const served = options.served ?? servedPage;
  const reload = options.reload ?? (() => location.reload());
  const down = () => document.getElementById('root')?.childElementCount === 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let waiting = false;
  let stopped = false;
  const look = async (places: KeptPlace[], looks: number) => {
    if (!down()) {
      if (looks < PART_LOOKS) timer = setTimeout(() => void look(places, looks + 1), PART_RETRY_MS);
      else waiting = false;
      return;
    }
    const answers = await served() !== null;
    if (stopped) return;
    if (!answers) { timer = setTimeout(() => void look(places, looks), PART_RETRY_MS); return; }
    try { sessionStorage.setItem(PART_KEY, String(Date.now())); } catch { return; /* a second time could not be told */ }
    keep(places);
    reload();
  };
  const onLost = () => {
    if (waiting) return;
    let last = 0;
    try { last = Number(sessionStorage.getItem(PART_KEY)) || 0; } catch { /* storage blocked */ }
    const early = Math.min(PART_AGAIN_MS, last + PART_AGAIN_MS - Date.now());
    waiting = true;
    const places = readPlaces();
    timer = setTimeout(() => void look(places, 1), Math.max(PART_LOOK_MS, early));
  };
  window.addEventListener('vite:preloadError', onLost);
  return () => { stopped = true; clearTimeout(timer); window.removeEventListener('vite:preloadError', onLost); };
}

/** Start following the Mac's page. Inside Fire for iPad and iPhone only (a Mac's window is reloaded by its app; a
 *  browser tab keeps the page it has). Also puts back the transcripts' places kept by the reload that loaded this page. */
export function followPage(options: FollowOptions = {}): () => void {
  if (typeof window === 'undefined') return () => {};
  const unplace = restorePlaces(takeKept());
  if (!fireApp() && !options.served) return unplace;
  const own = options.own !== undefined ? options.own
    : document.querySelector<HTMLMetaElement>('meta[name="fire-page"]')?.content || null;
  const served = options.served ?? servedPage;
  const reload = options.reload ?? (() => location.reload());
  let latest: string | null = null;
  let touchedAt = Date.now();
  let asking = false;
  let gone = false;
  const go = (trigger: FollowTrigger) => {
    if (gone || !reloadNow({ own, served: latest, held: pageHeld(), trigger, idleMs: Date.now() - touchedAt })) return;
    gone = true;
    keep(readPlaces());
    reload();
  };
  const ask = async (trigger: FollowTrigger) => {
    if (asking || document.visibilityState === 'hidden') return;
    asking = true;
    try { latest = await served() ?? latest; } finally { asking = false; }
    go(trigger);
  };
  const onReturn = () => { if (document.visibilityState === 'visible') void ask('return'); };
  const onTouch = () => { touchedAt = Date.now(); };
  const onReleased = () => go('released');
  const touches = ['pointerdown', 'keydown', 'wheel', 'touchstart'] as const;
  document.addEventListener('visibilitychange', onReturn);
  window.addEventListener('pageshow', onReturn);
  window.addEventListener('online', onReturn);
  for (const name of touches) window.addEventListener(name, onTouch, { capture: true, passive: true });
  released.add(onReleased);
  const timer = setInterval(() => void ask('tick'), FOLLOW_CHECK_MS);
  return () => {
    unplace();
    clearInterval(timer);
    released.delete(onReleased);
    document.removeEventListener('visibilitychange', onReturn);
    window.removeEventListener('pageshow', onReturn);
    window.removeEventListener('online', onReturn);
    for (const name of touches) window.removeEventListener(name, onTouch, { capture: true });
  };
}
