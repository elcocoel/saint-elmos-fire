// Fire (new): the Mac's arrangement of panes carries over to a paired iPad, one way. The panes live in the page's own
// storage (split-store.ts, the `fire.split-layout` keys), and storage is per origin, so the iPad never saw the Mac's.
// The engine keeps the Mac window's copy with a stamp that changes whenever it changes (engine/fire_engine/pane_layout.py).
// The rule, on the iPad, on open: the Mac's arrangement changed since this device last took it (another stamp) -> take
// it; the same stamp -> keep this device's own, rearranged or not. What the iPad rearranges never goes back to the Mac.
// A paired iPhone takes the same way, from the Mac or an iPad, whichever the user used last: the engine answers with that
// one's panes and stamp.
import { reloadKeptPanes } from './split-store';

export const PANE_PREFIX = 'fire.split-layout';
/** The stamp of the Mac's arrangement this device last took (outside the prefix: never sent, never taken). */
export const TAKEN_KEY = 'fire.panes.taken';

/** What the engine answers. `mac`: this page is the Mac's own window; `keeps`: it sends its panes (the Mac's, an iPad);
 *  `panes` false: an app limited to its own folder, which takes the closed chats alone. */
export type MacPanes = { mac: boolean; keeps?: boolean; panes?: boolean; stamp: string | null; keys: Record<string, string> };

const isPaneKey = (key: string): boolean => key === PANE_PREFIX || key.startsWith(`${PANE_PREFIX}.`);

/** The carry-over rule: a device (not the Mac's own window) takes the Mac's arrangement only when it is a newer one
 *  than it last took. */
export function takesMac(answer: MacPanes, taken: string | null): boolean {
  return !answer.mac && !!answer.stamp && answer.stamp !== taken && (answer.panes === false || Object.keys(answer.keys).length > 0);
}

/** Every pane key this page keeps, with its text (what the Mac's window sends). */
export function paneKeys(storage: Storage): Record<string, string> {
  const keys: Record<string, string> = {};
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    if (key && isPaneKey(key)) keys[key] = storage.getItem(key) ?? '';
  }
  return keys;
}

/** This device's arrangement replaced by the Mac's, and the stamp kept as taken. */
export function putMacPanes(storage: Storage, answer: MacPanes): void {
  const mine: string[] = [];
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    if (key && isPaneKey(key)) mine.push(key);
  }
  for (const key of mine) storage.removeItem(key);
  for (const [key, value] of Object.entries(answer.keys)) if (isPaneKey(key)) storage.setItem(key, value);
  if (answer.stamp) storage.setItem(TAKEN_KEY, answer.stamp);
}

/** Applies the rule to this page: true when the Mac's arrangement was taken (and the panes now show it). */
export function carryMacPanes(answer: MacPanes, storage: Storage): boolean {
  if (!takesMac(answer, storage.getItem(TAKEN_KEY))) return false;
  if (answer.panes === false) {
    storage.setItem(TAKEN_KEY, answer.stamp!);
    return true;
  }
  putMacPanes(storage, answer);
  reloadKeptPanes();
  return true;
}
