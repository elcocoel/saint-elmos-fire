// fire host file: the page's end of the engine's
// relay (engine/fire_engine/surface.py). Fire's page took capability frames from the initiating turn's stream, ran them
// through its registry, and returned the answer under the same request id, retaining it so a repeated delivery
// executed once. Here the page holds one WebSocket while it lives:
//   WS /api/surface/socket?tab=<id>   down: {event: 'surface_command', id, request}
//                                     up:   {type: 'result', id, answer}, {type: 'claim'} (the user looks at this page),
//                                           {type: 'working', id} every WORKING_MS while a command waits or runs
// Commands run one at a time, in the order they came.
// A WebSocket, not another event stream: the browser's six connections per host are already mostly the page's streams.
// It reconnects after a drop (an engine restart), as an event stream would. And it mounts Fire's window controls walk
// (controls.ts) for every door.
import { useEffect, useLayoutEffect } from 'react';
import { surfaceActions, type CapabilityAnswer, type SurfaceAction, type SurfaceRequest } from './actions';
import { createControlActions } from './controls';
import { keyboardPlace, type KeyboardPlace } from './keyboard-place';

export const SURFACE_SOCKET = '/api/surface/socket';
/** Answers kept per page, by request id (Fire kept them per endpoint): enough for any redelivery. */
const KEPT_ANSWERS = 64;
/** How often the page tells the engine it is still on a command (running it, or holding it behind others), so a long
 *  one ("start a hundred chats") or a burst sent together isn't cut off (engine/fire_engine/surface.py MAX_WAIT_S). */
export const WORKING_MS = 5_000;
const RECONNECT_MS = [500, 1_000, 2_000, 5_000];

export type SurfaceSocket = {
  onmessage: ((event: MessageEvent) => void) | null;
  onopen: (() => void) | null;
  onclose: (() => void) | null;
  readyState: number;
  send: (data: string) => void;
  close: () => void;
};

export type SurfaceBridgeDeps = Readonly<{
  tab: string;
  connect: (path: string) => SurfaceSocket;
  execute: (request: SurfaceRequest) => Promise<CapabilityAnswer>;
  /** Schedules a reconnect (setTimeout in the page). */
  later?: (run: () => void, ms: number) => unknown;
  /** Repeats the "working" heartbeat (setInterval in the page); returns its stop. */
  every?: (run: () => void, ms: number) => () => void;
}>;

export type SurfaceBridge = Readonly<{ claim: () => void; front: () => void; close: () => void; handle: (data: string) => Promise<void> }>;

const OPEN = 1;

/** Other frames the engine sends the page on this socket (surface_ready; shared_settings, shared-settings.ts). */
export type SurfaceEvent = { event: string; [key: string]: unknown };
const eventListeners = new Set<(frame: SurfaceEvent) => void>();

/** Hears the socket's other frames for as long as the page lives (or until the returned removal). */
export function onSurfaceEvent(listener: (frame: SurfaceEvent) => void): () => void {
  eventListeners.add(listener);
  return () => { eventListeners.delete(listener); };
}
let executingBurst: symbol | undefined;
/** The overlapping set of calls currently executing in this page; absent outside a bridge command. */
export const currentSurfaceBurst = () => executingBurst;
let executingPlace: KeyboardPlace | null | undefined;
/** Where the user's keyboard was when the executing call began (null: nowhere); undefined outside a bridge command. */
export const keyboardAtCallStart = () => executingPlace;

/** The bridge without React: one socket (reconnected after a drop), one answer per request id, however often it arrives. */
export function createSurfaceBridge(deps: SurfaceBridgeDeps): SurfaceBridge {
  const answers = new Map<string, Promise<CapabilityAnswer>>();
  // One command at a time: calls an agent sends together all act on the one window,
  // so each starts from what the one before it left (two splits at once would each read a layout the other changes).
  let queue: Promise<unknown> = Promise.resolve();
  let pending = 0;
  let burst: symbol;
  const every = deps.every ?? ((run: () => void, ms: number) => {
    const timer = setInterval(run, ms);
    return () => clearInterval(timer);
  });
  let socket: SurfaceSocket | null = null;
  let closed = false;
  let attempt = 0;
  const send = (message: unknown) => {
    if (socket && socket.readyState === OPEN) socket.send(JSON.stringify(message));
  };
  // Said when it changes, never asked for: whether this window is the one in front (the report's speech numbers).
  const front = () => { if (typeof document !== 'undefined') send({ type: 'front', front: document.hasFocus() }); };
  const handle = async (data: string) => {
    let frame: { event?: unknown; id?: unknown; request?: unknown };
    try {
      frame = JSON.parse(data);
    } catch {
      return;
    }
    if (frame?.event !== 'surface_command' && typeof frame?.event === 'string') {
      for (const listener of [...eventListeners]) {
        try { listener(frame as SurfaceEvent); } catch { /* one listener's error never stops the socket */ }
      }
      return;
    }
    if (frame?.event !== 'surface_command' || typeof frame.id !== 'string') return;
    const id = frame.id;
    let answer = answers.get(id);
    if (!answer) {
      const request = frame.request && typeof frame.request === 'object' ? (frame.request as SurfaceRequest) : { operation: '' };
      if (pending === 0) burst = Symbol('surface burst');
      const commandBurst = burst;
      pending += 1;
      const run = async () => {
        executingBurst = commandBurst;
        executingPlace = keyboardPlace();
        try {
          return await deps.execute(request);
        } catch (error: unknown) {
          return { ok: false, code: 'action_failed', message: error instanceof Error ? error.message : String(error) };
        } finally {
          executingBurst = undefined;
          executingPlace = undefined;
          pending -= 1;
        }
      };
      answer = queue.then(run, run);
      queue = answer;
      answers.set(id, answer);
      while (answers.size > KEPT_ANSWERS) answers.delete(answers.keys().next().value as string);
    }
    const stop = every(() => send({ type: 'working', id }), WORKING_MS);
    try {
      send({ type: 'result', id, answer: await answer });
    } finally {
      stop();
    }
  };
  const open = () => {
    if (closed) return;
    const next = deps.connect(`${SURFACE_SOCKET}?tab=${encodeURIComponent(deps.tab)}`);
    socket = next;
    next.onopen = () => {
      attempt = 0;
      if (typeof document === 'undefined' || document.visibilityState === 'visible') send({ type: 'claim' });
      front();
    };
    next.onmessage = (event) => void handle(String(event.data));
    next.onclose = () => {
      if (closed || socket !== next) return;
      socket = null;
      const wait = RECONNECT_MS[Math.min(attempt, RECONNECT_MS.length - 1)]!;
      attempt += 1;
      (deps.later ?? setTimeout)(open, wait);
    };
  };
  open();
  return {
    claim: () => send({ type: 'claim' }),
    front,
    close: () => {
      closed = true;
      socket?.close();
      socket = null;
    },
    handle,
  };
}

export function newSurfaceTabId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  return `tab-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

/** Holds the page's command socket while the page lives, and claims it whenever the user looks at it. */
export function useSurfaceBridge(enabled = true, tab?: string,
  receive?: (request: SurfaceRequest) => CapabilityAnswer | undefined): void {
  useEffect(() => {
    if (!enabled || typeof window === 'undefined' || typeof WebSocket === 'undefined') return;
    const scheme = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const bridge = createSurfaceBridge({
      tab: tab ?? newSurfaceTabId(),
      connect: (path) => new WebSocket(`${scheme}//${window.location.host}${path}`) as unknown as SurfaceSocket,
      // Whatever the request says, a relayed call is an agent's.
      execute: async (request) => receive?.(request) ?? surfaceActions.execute({ ...request, origin: 'agent', key: undefined }),
    });
    const claimIfVisible = () => {
      if (document.visibilityState === 'visible') bridge.claim();
    };
    window.addEventListener('focus', claimIfVisible);
    window.addEventListener('focus', bridge.front);
    window.addEventListener('blur', bridge.front);
    window.addEventListener('pointerdown', claimIfVisible, true);
    document.addEventListener('visibilitychange', claimIfVisible);
    return () => {
      window.removeEventListener('focus', claimIfVisible);
      window.removeEventListener('focus', bridge.front);
      window.removeEventListener('blur', bridge.front);
      window.removeEventListener('pointerdown', claimIfVisible, true);
      document.removeEventListener('visibilitychange', claimIfVisible);
      bridge.close();
    };
  }, [enabled, tab, receive]);
}

/** Fire's useSurfaceControlActions (from Saint Elmo Systems): the whole window's
 *  controls, for this door. Storage is read lazily: blocked persistence must not disable inspect or click. */
export function useSurfaceControlActions(door: string): void {
  useLayoutEffect(() => {
    if (typeof document === 'undefined') return;
    const storage = {
      getItem: (key: string) => window.localStorage.getItem(key),
      setItem: (key: string, value: string) => window.localStorage.setItem(key, value),
    };
    const unregister = createControlActions(() => document.documentElement, `fire:ui-bindings:v1:${door}`, storage)
      .map((action) => surfaceActions.register(action));
    return () => unregister.forEach((remove) => remove());
  }, [door]);
}

/** Registers a door's named actions while mounted. `actions` is read once; actions read their state through refs. */
export function useSurfaceActions(make: () => readonly SurfaceAction[]): void {
  useLayoutEffect(() => {
    const unregister = make().map((action) => surfaceActions.register(action));
    return () => unregister.forEach((remove) => remove());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
}
