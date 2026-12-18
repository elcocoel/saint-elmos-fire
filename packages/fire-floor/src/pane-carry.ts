// Fire (new): the Mac's arrangement of panes, carried to a paired iPad one way (engine/fire_engine/pane_layout.py,
// @elmo/transcript/orca/store/split-carry). The engine says whether this page is the Mac's own window:
//   - the Mac's window sends its pane keys after a pause in its changes (and once at the start);
//   - any other page (Fire on a paired iPad) takes the Mac's arrangement on open, and on a return to the app, when the
//     Mac's changed since it last took it, and never while something holds the page (the microphone open, a message on
//     its way, a reply speaking: page-follow's holds), so a message being spoken stays with its chat.
import { useSplitStore } from '@elmo/transcript/orca/store/split-store';
import { carryMacPanes, paneKeys, type MacPanes } from '@elmo/transcript/orca/store/split-carry';
import { pageHeld } from '@elmo/ui/page-follow';

const ROUTE = '/api/panes/layout';
/** The Mac's window sends once its panes have been still this long. */
export const SEND_AFTER_MS = 1_500;

const storage = (): Storage | null => {
  try { return window.localStorage; } catch { return null; }
};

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

/** Before the window is first drawn: on the Mac, start sending; elsewhere, the Mac's newer arrangement taken. */
export async function carryPanes(timeoutMs = 1_500): Promise<void> {
  if (typeof window === 'undefined') return;
  const answer = await read(timeoutMs);
  if (!answer) return;
  if (answer.mac) { sendWhenStill(); return; }
  const local = storage();
  if (local) carryMacPanes(answer, local);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible' || pageHeld()) return;
    void read(timeoutMs).then((now) => { const kept = storage(); if (now && kept && !pageHeld()) carryMacPanes(now, kept); });
  });
}
