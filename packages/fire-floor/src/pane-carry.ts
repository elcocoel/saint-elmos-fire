// Fire (new): the Mac's arrangement of panes, carried to a paired iPad one way (engine/fire_engine/pane_layout.py,
// @elmo/transcript/orca/store/split-carry). The engine says whether this page is the Mac's own window:
//   - the Mac's window sends its pane keys after a pause in its changes (and once at the start);
//   - any other page (Fire on a paired iPad) takes the Mac's arrangement on open, and on a return to the app, when the
//     Mac's changed since it last took it, and never while something holds the page (the microphone open, a message on
//     its way, a reply speaking: page-follow's holds), so a message being spoken stays with its chat; a take a hold
//     put off happens once the hold goes.
// The engine's answer can be late or missing: a page opening on a busy engine, an iPad back from the background
// before its tunnel has found the Mac again. The window is drawn after a short wait, and the answer is still taken when
// it comes; a return keeps asking for a while, as long as the app stays in front.
import { useSplitStore } from '@elmo/transcript/orca/store/split-store';
import { carryMacPanes, paneKeys, type MacPanes } from '@elmo/transcript/orca/store/split-carry';
import { pageHeld, whenPageReleased } from '@elmo/ui/page-follow';

const ROUTE = '/api/panes/layout';
/** The Mac's window sends once its panes have been still this long. */
export const SEND_AFTER_MS = 1_500;
/** How long one question to the engine may take. */
export const ASK_MS = 6_000;
/** The pauses between questions that got no answer, after an open or a return. */
export const RETRY_MS: readonly number[] = [1_000, 2_000, 4_000, 8_000, 15_000];

const storage = (): Storage | null => {
  try { return window.localStorage; } catch { return null; }
};

const pause = (ms: number) => new Promise<void>((done) => { setTimeout(done, ms); });

async function read(timeoutMs: number): Promise<MacPanes | null> {
  const controller = new AbortController();
  const stop = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(ROUTE, { cache: 'no-store', signal: controller.signal });
    if (!response.ok) return null;
    const body = await response.json() as Partial<MacPanes> & { ok?: boolean };
    if (!body.ok || typeof body.mac !== 'boolean' || typeof body.keys !== 'object' || body.keys === null) return null;
    return { mac: body.mac, stamp: typeof body.stamp === 'string' ? body.stamp : null, keys: body.keys };
  } catch {
    return null;
  } finally {
    clearTimeout(stop);
  }
}

function sendWhenStill(): void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const send = () => {
    timer = null;
    const local = storage();
    if (!local) return;
    void fetch(ROUTE, { method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ keys: paneKeys(local) }) }).catch(() => {});
  };
  const later = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(send, SEND_AFTER_MS);
  };
  useSplitStore.subscribe(later);
  later();
}

export type CarryOptions = { read?: (timeoutMs: number) => Promise<MacPanes | null>; wait?: (ms: number) => Promise<void> };

/** Before the window is first drawn (at most `timeoutMs`): on the Mac, start sending; elsewhere, the Mac's newer
 *  arrangement taken, then again on each return to the app. */
export async function carryPanes(timeoutMs = 1_500, options: CarryOptions = {}): Promise<void> {
  if (typeof window === 'undefined') return;
  const ask = options.read ?? read;
  const wait = options.wait ?? pause;
  let mac = false;
  let turn = 0;
  let unhold: (() => void) | null = null;
  const hidden = () => document.visibilityState === 'hidden';
  /** An answer: the Mac's window starts sending; a device takes it, now or once nothing holds the page. */
  const settle = (answer: MacPanes, mine: number) => {
    if (answer.mac) {
      if (!mac) { mac = true; sendWhenStill(); }
      return;
    }
    if (mine !== turn || hidden()) return;
    if (pageHeld()) { unhold = whenPageReleased(() => { unhold = null; void take(); }); return; }
    const kept = storage();
    if (kept) carryMacPanes(answer, kept);
  };
  /** Asks the engine until it answers, while the app stays in front; a newer open or return starts over. */
  const take = async (first?: Promise<MacPanes | null>) => {
    const mine = ++turn;
    unhold?.();
    unhold = null;
    for (let tries = 0; ; tries++) {
      if (mine !== turn || mac || hidden()) return;
      const answer = await (tries === 0 && first ? first : ask(ASK_MS));
      if (answer) { settle(answer, mine); return; }
      if (tries >= RETRY_MS.length) return;
      await wait(RETRY_MS[tries]!);
    }
  };
  const back = () => { if (!hidden() && !mac) void take(); };
  document.addEventListener('visibilitychange', () => {
    if (hidden()) { turn++; unhold?.(); unhold = null; return; } // gone again: what was pending waits for the next return
    back();
  });
  window.addEventListener('pageshow', (event) => { if (event.persisted) back(); });
  // The window waits for the first answer only so long; a later one is still taken.
  await Promise.race([take(ask(ASK_MS)), wait(timeoutMs)]);
}
