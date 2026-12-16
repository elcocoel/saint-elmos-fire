// fire host file: the phone's voice comes back with its route.
//
// On the phone the route to the Mac changes under a live conversation (Wi-Fi to the relay and back, a tunnel, a lift).
// The voice session redials on its own short list (conversation-session.ts, about half a minute) and then ends; the
// phone app's own watcher brings the door back but leaves a healthy page as it is. So the page waits for the route
// itself, asking the door the way every request does (the session cookie), and the view model opens the same
// conversation again when the door answers (useSwitchBoardVM modification 19).
//
// The phone is Fire's own app: its web view names itself `FirePhone/<n>` (apps/ios FireScreen.swift). A width or a
// pointer can't tell, an iPad is wider than the phone layout's query, and Safari on a phone never reaches the door.

import { browserAgent } from '@elmo/ui/client-platform';

/** Fire's iPhone and iPad app: the web view's product marker. */
const PHONE_SHELL = /\bFirePhone\/\d/;

/** The page runs inside Fire's phone app (iPhone or iPad). */
export function inPhoneShell(userAgent?: string): boolean {
  const agent = userAgent ?? browserAgent();
  return PHONE_SHELL.test(agent);
}

/** The one line the page shows while the voice is away. */
export const VOICE_RECONNECTING = 'Reconnecting…';

/** What the door said: here, not reachable, or this phone is no longer paired. */
export type RouteAnswer = 'up' | 'down' | 'revoked';

/** A cheap route the page already reads, behind the door's device check. */
export const ROUTE_PROBE_URL = '/api/speech-pipelines';
const PROBE_TIMEOUT_MS = 5_000;

/** Ask the door once. Any answer but a refusal of the device is "not yet". */
export async function askRoute(fetcher: typeof fetch = fetch): Promise<RouteAnswer> {
  const abort = typeof AbortController === 'undefined' ? null : new AbortController();
  const timer = abort ? setTimeout(() => abort.abort(), PROBE_TIMEOUT_MS) : undefined;
  try {
    const response = await fetcher(ROUTE_PROBE_URL, { cache: 'no-store', credentials: 'same-origin', signal: abort?.signal });
    if (response.ok) return 'up';
    return response.status === 401 || response.status === 403 ? 'revoked' : 'down';
  } catch {
    return 'down';
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/** How often a waiting page asks; the phone app's own watcher checks every two to five seconds. */
export const ROUTE_WATCH_EVERY_MS = 3_000;

export type RouteWatchDeps = Readonly<{
  ask: () => Promise<RouteAnswer>;
  onUp: () => void;
  onRevoked: () => void;
  every?: number;
  /** Moments worth asking at once (the network or the page came back). Returns its unsubscribe. */
  wake?: (ask: () => void) => () => void;
}>;

export type RouteWatch = Readonly<{ stop: () => void }>;

/** The browser's own hints that the route may be back. */
export function browserRouteWake(ask: () => void): () => void {
  if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return () => {};
  const visible = () => {
    if (typeof document === 'undefined' || document.visibilityState === 'visible') ask();
  };
  window.addEventListener('online', ask);
  window.addEventListener('pageshow', ask);
  window.addEventListener('focus', ask);
  if (typeof document !== 'undefined') document.addEventListener?.('visibilitychange', visible);
  return () => {
    window.removeEventListener('online', ask);
    window.removeEventListener('pageshow', ask);
    window.removeEventListener('focus', ask);
    if (typeof document !== 'undefined') document.removeEventListener?.('visibilitychange', visible);
  };
}

/**
 * Ask until the door answers, one question at a time; `up` and `revoked` end the watch and are said once.
 * `stop()` ends it from outside: nothing is asked or said after it, even by an answer already on its way.
 */
export function createRouteWatch(deps: RouteWatchDeps): RouteWatch {
  const every = deps.every ?? ROUTE_WATCH_EVERY_MS;
  let stopped = false;
  let asking = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let unwake: (() => void) | undefined;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    unwake?.();
  };
  const schedule = () => {
    if (stopped) return;
    if (timer !== undefined) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = undefined;
      void ask();
    }, every);
  };
  async function ask(): Promise<void> {
    if (stopped || asking) return;
    asking = true;
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    let answer: RouteAnswer;
    try {
      answer = await deps.ask();
    } catch {
      answer = 'down';
    }
    asking = false;
    if (stopped) return;
    if (answer === 'down') return schedule();
    stop();
    if (answer === 'up') deps.onUp();
    else deps.onRevoked();
  }
  unwake = deps.wake?.(() => { void ask(); });
  schedule();
  return { stop };
}
