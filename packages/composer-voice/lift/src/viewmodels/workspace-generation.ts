// Lifted from: Saint Elmo Systems
// Mode: verbatim
// Modifications: none
export type WorkspaceRealm = Readonly<{
  namespace: string | null;
  generation: number;
}>;

/** Monotonic realm identity: returning to the same namespace creates a new realm. */
export function createRealmClock(initialNamespace: string | null) {
  let generation = 0;
  let realm: WorkspaceRealm = Object.freeze({ namespace: initialNamespace, generation });
  return {
    current: () => realm,
    transition(namespace: string | null): WorkspaceRealm {
      if (namespace === realm.namespace) return realm;
      realm = Object.freeze({ namespace, generation: ++generation });
      return realm;
    },
    isCurrent(candidate: WorkspaceRealm): boolean {
      return candidate === realm;
    },
  };
}

export type OwnerClaim = Readonly<{
  realm: WorkspaceRealm;
  token: symbol;
  /** Mutable only through registry rekey; callers receive this stable handle. */
  session: { current: string };
}>;

function ownerKey(realm: WorkspaceRealm, session: string): string {
  return `${realm.generation}\u0000${realm.namespace ?? ''}\u0000${session}`;
}

/** Synchronous token-owned exclusion, deliberately independent of React state. */
export function createOwnerClaimRegistry() {
  const owners = new Map<string, symbol>();
  return {
    claim(realm: WorkspaceRealm, session: string): OwnerClaim | null {
      const key = ownerKey(realm, session);
      if (owners.has(key)) return null;
      const token = Symbol(session);
      owners.set(key, token);
      return { realm, token, session: { current: session } };
    },
    rekey(claim: OwnerClaim, nextSession: string): boolean {
      const oldKey = ownerKey(claim.realm, claim.session.current);
      if (owners.get(oldKey) !== claim.token) return false;
      const nextKey = ownerKey(claim.realm, nextSession);
      const successor = owners.get(nextKey);
      if (successor && successor !== claim.token) return false;
      owners.delete(oldKey);
      owners.set(nextKey, claim.token);
      claim.session.current = nextSession;
      return true;
    },
    release(claim: OwnerClaim): void {
      const key = ownerKey(claim.realm, claim.session.current);
      if (owners.get(key) === claim.token) owners.delete(key);
    },
  };
}

export type TransportHandle = Readonly<{ realm: WorkspaceRealm; token: symbol }>;

/**
 * `retireTransportAfterStopAcknowledgement` lived here. It sequenced one thing
 * — retire the local transport only after the runtime acknowledged the stop —
 * and the rule it encoded was too weak: an ACKNOWLEDGEMENT is the authority
 * accepting the request, which is not the turn ending. The ordering now lives
 * in `usecases/cancelTurn`, gated on a witnessed durable terminal for the exact
 * turn, so a stop that was merely accepted no longer retires anything and no
 * longer claims `reasoning_cancelled`.
 *
 * Recorded rather than silently dropped: a helper that survives with no caller
 * reads as a fence somebody is still standing behind.
 */

/** Per-turn ownership. A finalizer can never delete another turn's transport. */
export function createTransportRegistry<T>() {
  const entries = new Map<symbol, {
    realm: WorkspaceRealm;
    transport: T;
    key?: () => string;
  }>();
  return {
    register(realm: WorkspaceRealm, transport: T, key?: () => string): TransportHandle {
      const handle = { realm, token: Symbol('transport') };
      entries.set(handle.token, { realm, transport, key });
      return handle;
    },
    release(handle: TransportHandle): void {
      entries.delete(handle.token);
    },
    has(handle: TransportHandle): boolean {
      return entries.has(handle.token);
    },
    /**
     * Does this door hold an open per-turn transport on this conversation?
     *
     * The read side of the same per-turn ownership `abortKey` acts on, and the
     * one honest answer to "is this device streaming this conversation's turn
     * itself". A caller that wants to know whether its own stream is the fresher
     * account of a row asks THIS rather than asking whether the conversation is
     * busy — a turn can be in flight over a wire this door did not open.
     */
    holdsKey(realm: WorkspaceRealm, key: string): boolean {
      for (const entry of entries.values()) {
        if (entry.realm === realm && entry.key?.() === key) return true;
      }
      return false;
    },
    abortRealm(realm: WorkspaceRealm, abort: (transport: T) => void): void {
      for (const [token, entry] of entries) {
        if (entry.realm !== realm) continue;
        entries.delete(token);
        abort(entry.transport);
      }
    },
    abortKey(realm: WorkspaceRealm, key: string, abort: (transport: T) => void): void {
      for (const [token, entry] of entries) {
        if (entry.realm !== realm || entry.key?.() !== key) continue;
        entries.delete(token);
        abort(entry.transport);
      }
    },
  };
}
