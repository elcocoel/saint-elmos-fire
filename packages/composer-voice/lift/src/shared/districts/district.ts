/**
 * The district runtime — the caching organ's one mechanism (design §9.5, §10.3, §13.1).
 *
 * A district owns a fact, publishes it as named SLICES in domain words, and accepts
 * commands. This file is the part that makes or breaks the design:
 *
 *   `useSyncExternalStore` requires a CACHED snapshot. A district that derives on every
 *   call returns a fresh object each time, React sees a changed snapshot forever, and
 *   re-renders in an infinite loop. So the district derives ON NOTIFICATION, stores the
 *   result, and `slice()` returns the stored reference. Structural sharing on top means
 *   an unmoved slice keeps its identity even though the whole contract was re-derived —
 *   which is what lets one district change wake only the readers whose slice moved.
 *
 * Two mechanics are taken by reference from TanStack Query (its `replaceEqualDeep` and
 * the memoised `select`), not by adoption: this package is UI-free with a Swift twin
 * (Doctrine 8/14), and stacking a timer-based invalidation authority on the elevator's
 * notice-based one would be two opinions about when a row is stale — the storm's shape.
 * Steal the mechanics, keep the authority.
 *
 * One deliberate departure from the seed in §10.3: subscription is PER SLICE, not per
 * district. `subscribe(key, listener)` fires only when that slice's identity moved. The
 * seed's whole-district `subscribe` would have every reader's listener fire on every
 * change (§10.3 stated that plainly as "not claimed"); a per-slice subscription removes
 * it, and it is also what makes two further things possible: the district learns which
 * request-shaped facts (a search, an authored document) are actually WANTED and may
 * acquire them on the first subscriber, and the fan-out number — how many live readers
 * per slice — becomes continuously observable in `diagnostics()` instead of
 * archaeologically recoverable (§13.1.2). The one React hook in the door binds exactly
 * this: `useSyncExternalStore((l) => d.subscribe(k, l), () => d.slice(k), () => d.slice(k))`.
 *
 * The runtime knows no transport and no feature. Each district file supplies `attach`
 * (how notifications arrive), `derive` (held state → contract), and `commands`.
 */

import { LOADING } from "./presence";

export type Listener = () => void;

export type DistrictDiagnostics = Readonly<{
  name: string;
  /**
   * How many times the contract was re-derived. Acceptance row 4 reads this: one per
   * notification, plus one each time a slice gains its first reader (the wanted set
   * changed), never one per reader.
   */
  derivations: number;
  /** How many transport notifications arrived. */
  notifications: number;
  /** Per slice: how many times its identity moved — the redraw budget, directly. */
  moves: Readonly<Record<string, number>>;
  /** Per slice: how many live listeners — the fan-out number, directly. */
  subscribers: Readonly<Record<string, number>>;
}>;

export interface District<C extends object, Cmd = Readonly<Record<string, never>>> {
  readonly name: string;
  /**
   * Subscribe to ONE slice. The listener fires only when that slice's identity moved.
   * Never fetches, never opens a socket: a first subscriber may make the district ASK
   * its transport for a request-shaped fact, which is the district's privilege, not
   * the reader's.
   */
  subscribe<K extends keyof C>(key: K, listener: Listener): () => void;
  /** Cached and identity-stable. Never derives per call. */
  slice<K extends keyof C>(key: K): C[K];
  /**
   * The whole current contract — for diagnostics, devtools and tests ONLY. A
   * component that reads the whole contract redraws on every change; that is the
   * §9.5 defect, and `useSlice` is the only sanctioned read.
   */
  inspect(): Readonly<Partial<C>>;
  readonly commands: Cmd;
  diagnostics(): DistrictDiagnostics;
  /** Detach from the transport and forget every listener. */
  close(): void;
}

export type DistrictSpec<C extends object, Cmd> = Readonly<{
  name: string;
  /** Attach to the transport(s). Call `changed` on every notification. Return the detach. */
  attach(changed: Listener): () => void;
  /**
   * Derive the whole contract from held state. Called on notification and when the
   * wanted set changes — never on read. `wanted` names the slices with live listeners,
   * so a family of request-shaped keys (searches, authored documents) can be derived
   * for exactly the members somebody is looking at.
   */
  derive(wanted: ReadonlySet<keyof C>): Partial<C>;
  /**
   * A slice gained its first listener. The place to ask the transport for a
   * request-shaped fact. May return a release, called when the last listener leaves.
   */
  onWanted?(key: keyof C): void | (() => void);
  /** The value of a slice the derivation did not produce (not yet held). Defaults to LOADING. */
  absent?(key: keyof C): C[keyof C];
  commands: Cmd;
}>;

// ── structural sharing ────────────────────────────────────────────────────────────

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * Return `next` with every sub-tree that is deeply equal to the corresponding sub-tree
 * of `prev` replaced by `prev`'s reference — and `prev` itself when the whole thing is
 * equal. New objects and arrays come back frozen: a slice is read-only by construction,
 * so writing through the read path is a TypeError, never a silent shared-state edit.
 *
 * Only plain objects and arrays are walked. Anything else (a Date, a class instance,
 * a function) is compared by identity and passed through.
 */
export function share<T>(prev: unknown, next: T): T {
  if (Object.is(prev, next)) return next;
  const arrays = Array.isArray(prev) && Array.isArray(next);
  const objects = !arrays && isPlainObject(prev) && isPlainObject(next);
  if (!arrays && !objects) {
    if (Array.isArray(next)) return freezeArray(next) as T;
    if (isPlainObject(next)) return freezeObject(next) as T;
    return next;
  }
  if (arrays) {
    const a = prev as unknown[];
    const b = next as unknown[];
    const copy: unknown[] = new Array(b.length);
    let kept = 0;
    let untouched = Object.isFrozen(b);
    for (let i = 0; i < b.length; i++) {
      copy[i] = i < a.length ? share(a[i], b[i]) : share(undefined, b[i]);
      if (i < a.length && Object.is(copy[i], a[i])) kept += 1;
      if (!Object.is(copy[i], b[i])) untouched = false;
    }
    if (a.length === b.length && kept === a.length) return a as T;
    // An already-frozen `next` whose members all stood is returned as itself: a shared
    // constant (LOADING) keeps its one identity across a transition.
    return (untouched ? b : Object.freeze(copy)) as T;
  }
  const a = prev as Record<string, unknown>;
  const b = next as Record<string, unknown>;
  const aKeys = Object.keys(a);
  const bKeys = Object.keys(b);
  const copy: Record<string, unknown> = {};
  let kept = 0;
  let untouched = Object.isFrozen(b);
  for (const key of bKeys) {
    const had = Object.prototype.hasOwnProperty.call(a, key);
    copy[key] = had ? share(a[key], b[key]) : share(undefined, b[key]);
    if (had && Object.is(copy[key], a[key])) kept += 1;
    if (!Object.is(copy[key], b[key])) untouched = false;
  }
  if (aKeys.length === bKeys.length && kept === aKeys.length) return a as T;
  return (untouched ? b : Object.freeze(copy)) as T;
}

function freezeArray(value: unknown[]): readonly unknown[] {
  if (Object.isFrozen(value)) return value;
  return Object.freeze(value.map((item) => share(undefined, item)));
}

function freezeObject(value: Record<string, unknown>): Readonly<Record<string, unknown>> {
  if (Object.isFrozen(value)) return value;
  const copy: Record<string, unknown> = {};
  for (const key of Object.keys(value)) copy[key] = share(undefined, value[key]);
  return Object.freeze(copy);
}

// ── the runtime ───────────────────────────────────────────────────────────────────

export function createDistrict<C extends object, Cmd>(spec: DistrictSpec<C, Cmd>): District<C, Cmd> {
  type Key = keyof C;
  const listeners = new Map<Key, Set<Listener>>();
  const releases = new Map<Key, () => void>();
  const absent = new Map<Key, C[Key]>();
  const moves: Record<string, number> = {};
  let derivations = 0;
  let notifications = 0;
  let current: Partial<C> = Object.freeze({}) as Partial<C>;
  let closed = false;

  const wanted = (): ReadonlySet<Key> => new Set(listeners.keys());

  const derive = (): void => {
    derivations += 1;
    const next = share(current, spec.derive(wanted()));
    if (Object.is(next, current)) return;
    const previous = current;
    current = next;
    const moved: Key[] = [];
    const keys = new Set<Key>([...(Object.keys(previous) as Key[]), ...(Object.keys(next) as Key[])]);
    for (const key of keys) {
      if (!Object.is(previous[key], next[key])) moved.push(key);
    }
    let failure: unknown = null;
    for (const key of moved) {
      moves[String(key)] = (moves[String(key)] ?? 0) + 1;
      const set = listeners.get(key);
      if (!set) continue;
      for (const listener of [...set]) {
        try {
          listener();
        } catch (error) {
          failure ??= error;
        }
      }
    }
    if (failure !== null) throw failure;
  };

  const changed = (): void => {
    if (closed) return;
    notifications += 1;
    derive();
  };

  const detach = spec.attach(changed);
  derive();

  const absentFor = (key: Key): C[Key] => {
    let value = absent.get(key);
    if (value === undefined) {
      value = spec.absent ? spec.absent(key) : (LOADING as unknown as C[Key]);
      absent.set(key, value);
    }
    return value;
  };

  return {
    name: spec.name,
    commands: spec.commands,
    slice<K extends Key>(key: K): C[K] {
      return Object.prototype.hasOwnProperty.call(current, key) ? (current[key] as C[K]) : (absentFor(key) as C[K]);
    },
    inspect(): Readonly<Partial<C>> {
      return current;
    },
    subscribe<K extends Key>(key: K, listener: Listener): () => void {
      let set = listeners.get(key);
      const first = !set;
      if (!set) {
        set = new Set();
        listeners.set(key, set);
      }
      set.add(listener);
      if (first) {
        const release = spec.onWanted?.(key);
        if (typeof release === 'function') releases.set(key, release);
        // A newly wanted request-shaped slice may already be held: derive now so the
        // reader's first post-subscribe read is right, without waiting for a notice.
        derive();
      }
      return () => {
        const held = listeners.get(key);
        if (!held) return;
        held.delete(listener);
        if (held.size === 0) {
          listeners.delete(key);
          const release = releases.get(key);
          releases.delete(key);
          release?.();
        }
      };
    },
    diagnostics(): DistrictDiagnostics {
      const subscribers: Record<string, number> = {};
      for (const [key, set] of listeners) subscribers[String(key)] = set.size;
      return Object.freeze({ name: spec.name, derivations, notifications, moves: Object.freeze({ ...moves }), subscribers: Object.freeze(subscribers) });
    },
    close(): void {
      if (closed) return;
      closed = true;
      detach();
      for (const release of releases.values()) release();
      releases.clear();
      listeners.clear();
    },
  };
}

// ── mutation ids ──────────────────────────────────────────────────────────────────

let serial = 0;

/** A fresh id for one deliberate edit. Random where the platform offers it, sequential otherwise. */
export function newMutationId(prefix = 'm'): string {
  const random = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto?.randomUUID;
  serial += 1;
  return random ? `${prefix}-${random.call(globalThis.crypto)}` : `${prefix}-${Date.now().toString(36)}-${serial}`;
}
