// Fire (new): an arrangement of panes, carried one way: from the Mac to a paired iPad, and to a paired iPhone from the
// Mac or an iPad, whichever the user used last (engine/fire_engine/pane_layout.py says from where;
// @elmo/transcript/orca/store/split-carry). The engine says what this page is:
//   - a page that keeps its panes there (the Mac's own window, an iPad) sends its pane keys after a pause in its changes
//     (and once at the start), and says when the user uses it: a press or a key the browser says came from a person, so
//     an agent's press in the window never counts;
//   - any page but the Mac's takes the arrangement on open, and on a return to the app, when it changed since it last
//     took one, and never while something holds the page (the microphone open, a message on its way, a reply speaking:
//     page-follow's holds), so a message being spoken stays with its chat; a take a hold put off happens once the hold
//     goes. The chats closed there come with it: the page tells the engine which arrangement it takes before its panes
//     show it, so a chat closed there is closed here in the same step, and a bot's pane, which holds every chat listed
//     for the bot, has none of them to bring back.
//   - another app on the Mac takes the same way, but only as its page opens: the page says so when it asks (`opening`),
//     and on a return the engine has nothing for it, so what the user arranged there stays.
// The engine's answer can be late or missing: a page opening on a busy engine, an iPad back from the background
// before its tunnel has found the Mac again. The window is drawn after a short wait, and the answer is still taken when
// it comes; a return keeps asking for a while, as long as the app stays in front.
import { useSplitStore } from '@elmo/transcript/orca/store/split-store';
import { carryMacPanes, paneKeys, takesMac, TAKEN_KEY, type MacPanes } from '@elmo/transcript/orca/store/split-carry';
import { pageHeld, whenPageReleased } from '@elmo/ui/page-follow';

const ROUTE = '/api/panes/layout';
const TAKEN_ROUTE = '/api/panes/taken';
const USED_ROUTE = '/api/panes/used';
/** A page sends its panes once they have been still this long. */
export const SEND_AFTER_MS = 1_500;
/** While the user keeps pressing and typing, the engine hears it this often. */
export const USED_EVERY_MS = 3_000;
/** How long one question to the engine may take. */
export const ASK_MS = 6_000;
/** The pauses between questions that got no answer, after an open or a return. */
export const RETRY_MS: readonly number[] = [1_000, 2_000, 4_000, 8_000, 15_000];

const storage = (): Storage | null => {
  try { return window.localStorage; } catch { return null; }
};

const pause = (ms: number) => new Promise<void>((done) => { setTimeout(done, ms); });

async function read(timeoutMs: number, opening: boolean): Promise<MacPanes | null> {
  const controller = new AbortController();
  const stop = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(opening ? `${ROUTE}?opening=1` : ROUTE, { cache: 'no-store', signal: controller.signal });
    if (!response.ok) return null;
    const body = await response.json() as Partial<MacPanes> & { ok?: boolean };
    if (!body.ok || typeof body.mac !== 'boolean' || typeof body.keys !== 'object' || body.keys === null) return null;
    return { mac: body.mac, keeps: body.keeps ?? body.mac, panes: body.panes, stamp: typeof body.stamp === 'string' ? body.stamp : null, keys: body.keys };
  } catch {
    return null;
  } finally {
    clearTimeout(stop);
  }
}

/** Tells the engine this device takes that arrangement; false: it could not, or it changed again meanwhile. */
async function tellTaken(stamp: string): Promise<boolean> {
  const controller = new AbortController();
  const stop = setTimeout(() => controller.abort(), ASK_MS);
  try {
    const response = await fetch(TAKEN_ROUTE, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ stamp }), signal: controller.signal });
    return response.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(stop);
  }
}

const MODIFIERS = new Set(['Alt', 'CapsLock', 'Control', 'Fn', 'Meta', 'Shift']);

/** This page's panes, and the user's use of it, sent to the engine. The answer sends what waits, now. */
function keepSending(): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let unsent = false; // the last send did not reach the engine
  let used = false; // by the user, since the panes were last sent
  const send = () => {
    if (timer) clearTimeout(timer);
    timer = null;
    const local = storage();
    if (!local) return;
    const saying = used;
    used = unsent = false;
    void fetch(ROUTE, { method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ keys: paneKeys(local), used: saying }) }).catch(() => { used ||= saying; unsent = true; });
  };
  const later = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(send, SEND_AFTER_MS);
  };
  let quiet: ReturnType<typeof setTimeout> | null = null;
  let again = false; // used while quiet: said once the quiet ends
  const say = () => {
    again = false;
    quiet = setTimeout(() => { quiet = null; if (again) say(); }, USED_EVERY_MS);
    void fetch(USED_ROUTE, { method: 'POST' }).catch(() => {});
  };
  const use = (event: Event) => {
    if (!event.isTrusted || MODIFIERS.has((event as KeyboardEvent).key)) return;
    used = true;
    if (quiet) again = true;
    else say();
  };
  // A press that scrolls ends in pointercancel, never here.
  window.addEventListener('pointerup', use, { capture: true, passive: true });
  window.addEventListener('keydown', use, { capture: true, passive: true });
  useSplitStore.subscribe(later);
  later();
  return () => {
    if (quiet) clearTimeout(quiet);
    quiet = null;
    if (again) { again = false; void fetch(USED_ROUTE, { method: 'POST' }).catch(() => {}); }
    if (timer || unsent) send();
  };
}

export type CarryOptions = {
  read?: (timeoutMs: number, opening: boolean) => Promise<MacPanes | null>;
  tell?: (stamp: string) => Promise<boolean>;
  wait?: (ms: number) => Promise<void>;
};

/** Before the window is first drawn (at most `timeoutMs`): on the Mac and an iPad, start sending; elsewhere, the newer
 *  arrangement taken, then again on each return to the app. */
export async function carryPanes(timeoutMs = 1_500, options: CarryOptions = {}): Promise<void> {
  if (typeof window === 'undefined') return;
  const ask = options.read ?? read;
  const tell = options.tell ?? tellTaken;
  const wait = options.wait ?? pause;
  let mac = false;
  let opening = true; // until this page has taken, or had nothing to take
  let sendNow: (() => void) | null = null;
  let turn = 0;
  let unhold: (() => void) | null = null;
  const hidden = () => document.visibilityState === 'hidden';
  /** Not now: the app is not in front, a newer return asks, or something holds the page (taken once it goes). */
  const putOff = (mine: number): boolean => {
    if (mine !== turn || hidden()) return true;
    if (!pageHeld()) return false;
    unhold = whenPageReleased(() => { unhold = null; void take(); });
    return true;
  };
  /** An answer: a page that keeps its panes starts sending; a device takes it, now or once nothing holds the page.
   *  False: the engine did not hear that it is taken, so it is asked again. */
  const settle = async (answer: MacPanes, mine: number): Promise<boolean> => {
    if (answer.keeps) sendNow ??= keepSending();
    if (answer.mac) { mac = true; return true; }
    if (putOff(mine)) return true;
    const kept = storage();
    if (!kept || !takesMac(answer, kept.getItem(TAKEN_KEY))) { opening = false; return true; }
    if (!await tell(answer.stamp!)) return false;
    if (!putOff(mine)) { carryMacPanes(answer, kept); opening = false; }
    return true;
  };
  /** Asks the engine until it answers, while the app stays in front; a newer open or return starts over. */
  const take = async (first?: Promise<MacPanes | null>) => {
    const mine = ++turn;
    unhold?.();
    unhold = null;
    for (let tries = 0; ; tries++) {
      if (mine !== turn || mac || hidden()) return;
      const answer = await (tries === 0 && first ? first : ask(ASK_MS, opening));
      if (answer && await settle(answer, mine)) return;
      if (tries >= RETRY_MS.length) return;
      await wait(RETRY_MS[tries]!);
    }
  };
  const back = () => { if (!hidden() && !mac) void take(); };
  document.addEventListener('visibilitychange', () => {
    if (hidden()) { turn++; unhold?.(); unhold = null; sendNow?.(); return; } // gone again: what was pending waits for the next return
    back();
  });
  window.addEventListener('pageshow', (event) => { if (event.persisted) back(); });
  // The window waits for the first answer only so long; a later one is still taken.
  await Promise.race([take(ask(ASK_MS, opening)), wait(timeoutMs)]);
}
