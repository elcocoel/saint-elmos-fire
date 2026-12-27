// Fire (new): Fire's own settings, the same on every device Fire is open on (the Mac's window, a
// paired iPad or iPhone). They are kept by the engine (engine/fire_engine/fire_settings.py); the page keeps a copy in its
// own storage, where every part of it already reads them, so nothing else changes:
//   - loadSharedSettings(), before the window is first drawn: the engine's values go into this page's storage (the
//     first time, when the engine has none, this device's own go up instead);
//   - installSharedSettings(): from then on, a write to one of these keys in this page also goes to the engine, and a
//     change made on another device arrives on the page's socket (bridge.ts) and is put in place, with the same
//     `storage` event the page's parts already answer when another tab changes a setting.
// What differs by device (the panel's width, which panel is open, drafts) and the arrangement of panes are not here.
import { sayLine } from '@elmo/ui/say-line';
import { onSurfaceEvent } from './bridge';

/** The keys every Fire device shares (engine/fire_engine/fire_settings.py KEYS: the same list). */
export const SHARED_KEYS: readonly string[] = [
  'switchboard:speech-pipeline', 'switchboard:voice-mode', 'fire:voice-picker-scope',
  'constellation.appearance.themeId', 'constellation.appearance.mode', 'fire.appearance', 'fire:made-themes:v1',
  'fire.chat-width', 'fire.panel-model-line', 'fire.sidebar.duplicate-pins',
  'fire.sidebar.hide-other-devices',
  // the terminal's behaviour and look; its GPU and Option key stay each device's own (fire.terminal.device)
  'fire.terminal.preferences', 'fire.terminal.appearance',
];
const SHARED = new Set(SHARED_KEYS);
const ROUTE = '/api/settings/shared';
const WRITE_MS = 120;

type Answer = { ok?: boolean; revision?: number; values?: Record<string, string>; error?: string };

const writer = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
  ? crypto.randomUUID() : `page-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
let revision = 0;
let pending = new Map<string, string | null>();
let timer: ReturnType<typeof setTimeout> | null = null;
let quiet = 0; // > 0 while this module itself writes the page's storage (an arriving value is not sent back)
/** Until the engine's settings are read, this page's writes wait: they go up with the first upload, or the engine's win. */
let loaded = false;
/** What the engine holds, as this page last heard it: a write of the same value is a part of the page answering a
 *  change it was given, never sent back (it could undo a newer change made on another device meanwhile). */
const known = new Map<string, string | null>();
const learn = (values: Record<string, string | null>, all: boolean) => {
  for (const key of all ? SHARED_KEYS : Object.keys(values)) known.set(key, Object.hasOwn(values, key) ? values[key] ?? null : null);
};

const storage = (): Storage | null => {
  try { return typeof window !== 'undefined' ? window.localStorage : null; } catch { return null; }
};

/** Puts values in this page's storage; with `all`, a shared key the engine doesn't hold goes back to its default. */
function putInPlace(values: Record<string, string | null>, all: boolean): boolean {
  const local = storage();
  learn(values, all);
  if (!local) return false;
  let changed = false;
  for (const key of all ? SHARED_KEYS : Object.keys(values).filter((k) => SHARED.has(k))) {
    const next = Object.hasOwn(values, key) ? values[key] ?? null : null;
    const was = local.getItem(key);
    if (was === next) continue;
    changed = true;
    quiet += 1;
    try {
      if (next === null) local.removeItem(key);
      else local.setItem(key, next);
    } catch {
      // a full or refused storage: the page keeps what it had
    } finally {
      quiet -= 1;
    }
    try {
      window.dispatchEvent(new StorageEvent('storage', { key, oldValue: was, newValue: next, storageArea: local, url: location.href }));
    } catch {
      // an old engine without StorageEvent: the next start reads it
    }
  }
  return changed;
}

async function read(timeoutMs?: number): Promise<Answer | null> {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const stop = timeoutMs && controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    const response = await fetch(ROUTE, { signal: controller?.signal });
    if (!response.ok) return null;
    return await response.json() as Answer;
  } catch {
    return null;
  } finally {
    if (stop) clearTimeout(stop);
  }
}

async function send(values: Record<string, string | null>, keepalive = false): Promise<Answer | null> {
  try {
    const response = await fetch(ROUTE, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ values, writer }), keepalive });
    const answer = await response.json().catch(() => null) as Answer | null;
    return response.ok ? answer : { ok: false, error: answer?.error };
  } catch {
    return null;
  }
}

/** A change the engine didn't keep stays this page's, to be sent again (the next change, the socket or the window back).
 *  Refused, the person hears it isn't saved; an engine that is away is back in a moment. */
function unsaved(values: Record<string, string | null>, answer: Answer | null): void {
  for (const [key, value] of Object.entries(values)) {
    known.delete(key);
    if (!pending.has(key)) pending.set(key, value);
  }
  if (answer) sayLine('Setting not saved');
}

/** Everything the engine holds now, in place (a device back from away, a gap in the changes). */
async function catchUp(): Promise<void> {
  const now = await read();
  if (!now?.ok || typeof now.revision !== 'number') return;
  if (pending.size) return; // this page's own change is on its way; its answer brings the rest
  revision = now.revision;
  putInPlace(now.values ?? {}, true);
}

/** Before the window is first drawn: the engine's settings in this page's storage. The first time (the engine holds
 *  none yet), this device's own go up instead, so the settings the user already made are the ones every device gets.
 *  True when the engine's changed what this page had (the window's boot reads them again). */
export async function loadSharedSettings(timeoutMs = 1_500): Promise<boolean> {
  try {
    return await load(timeoutMs);
  } finally {
    loaded = true;
  }
}

async function load(timeoutMs: number): Promise<boolean> {
  const now = await read(timeoutMs);
  if (!now?.ok || typeof now.revision !== 'number') {
    if (pending.size && !timer) timer = setTimeout(flush, WRITE_MS); // no engine now: this page's writes go when it answers
    return false;
  }
  const held = now.values ?? {};
  if (now.revision === 0 && !Object.keys(held).length) {
    const local = storage();
    const mine: Record<string, string> = {};
    for (const key of SHARED_KEYS) {
      const value = local?.getItem(key);
      if (value !== null && value !== undefined) mine[key] = value;
    }
    pending = new Map(); // what this page wrote meanwhile is in its storage, so in `mine`
    learn(mine, true);
    if (Object.keys(mine).length) {
      const answer = await send(mine);
      if (answer?.ok && typeof answer.revision === 'number') revision = answer.revision;
    }
    return false;
  }
  pending = new Map(); // the engine's settings win over what this page wrote before it knew them
  revision = now.revision;
  return putInPlace(held, true);
}

function flush(leaving = false): void {
  if (timer) clearTimeout(timer);
  timer = null;
  const values = Object.fromEntries([...pending].filter(([key, value]) => known.get(key) !== value));
  pending = new Map();
  if (!Object.keys(values).length) return;
  learn(values, false);
  // Leaving (a reload, a closed tab): the change still goes, so the next page reads it from the engine.
  void send(values, leaving).then((answer) => {
    if (!answer?.ok) unsaved(values, answer);
    if (!answer?.ok || typeof answer.revision !== 'number') return;
    // Only this change since what this page last had: it is all in place already. Anything else: read it all.
    if (answer.revision === revision + 1) revision = answer.revision;
    else void catchUp();
  });
}

/** The engine, or this window, is back: what is still to be saved goes first; else what was missed comes in. */
function resume(): void {
  if (pending.size && loaded && !timer) flush();
  else void catchUp();
}

let installed = false;

/** From now on, this page's writes to the shared keys go to the engine, and other devices' changes come in. */
export function installSharedSettings(): void {
  if (installed || typeof window === 'undefined' || typeof Storage === 'undefined') return;
  installed = true;
  const setItem = Storage.prototype.setItem;
  const removeItem = Storage.prototype.removeItem;
  const forward = (area: Storage, key: string, value: string | null) => {
    if (quiet || area !== storage() || !SHARED.has(key)) return;
    if (!pending.has(key) && known.get(key) === value) return; // the same as the engine holds: nothing to send
    pending.set(key, value);
    if (loaded && !timer) timer = setTimeout(flush, WRITE_MS);
  };
  Storage.prototype.setItem = function (this: Storage, key: string, value: string) {
    setItem.call(this, key, value);
    forward(this, key, String(value));
  };
  Storage.prototype.removeItem = function (this: Storage, key: string) {
    removeItem.call(this, key);
    forward(this, key, null);
  };
  // A change made just before the page goes away would otherwise wait for a timer that never fires.
  window.addEventListener('pagehide', () => { if (loaded && pending.size) flush(true); });
  onSurfaceEvent((frame) => {
    if (frame.event === 'surface_ready') { resume(); return; } // the socket is back: what was missed meanwhile
    if (frame.event !== 'shared_settings' || typeof frame.revision !== 'number') return;
    if (frame.revision <= revision) return; // already in place
    if (frame.writer === writer || frame.revision !== revision + 1) { void catchUp(); return; }
    revision = frame.revision;
    putInPlace((frame.values ?? {}) as Record<string, string | null>, false);
  });
  const back = () => { if (document.visibilityState === 'visible') resume(); };
  window.addEventListener('focus', back);
  document.addEventListener('visibilitychange', back);
}
