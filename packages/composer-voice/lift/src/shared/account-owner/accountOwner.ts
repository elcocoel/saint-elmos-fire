/**
 * The account owner — the local placement of the Authority Elevator contract.
 *
 * One instance per signed-in app instance, alive independently of any drawer or
 * component. It keeps the four slow families of account state at stable local
 * addresses, serves reads synchronously with zero I/O, renews the app's request
 * credential on demand, receives committed source changes from
 * above, routes deliberate edits upward to their existing writers, and repairs itself
 * after missed notices, sleep, or an account switch.
 *
 * Nothing here runs on a timer (DEC-034). A fact is refreshed when its change notice
 * arrives, when the person returns to the tab, or on demand; a failed read is retried a
 * bounded number of times while the tab is visible and then left for the next return or
 * action. It owns no transport. Every port is injected: the batched projection read (`sync`),
 * the provider's credential getter (`credential`) and the registered writers. That is
 * what lets its behaviour be proven with a fake clock and no network, and what keeps
 * the React binding a thin adapter.
 *
 * Bill of rights this file enforces (contract §2):
 *   1  read/subscribe never fetch — acquisition is `ensure`/`reconcile`/the scheduler;
 *   2  the binding epoch, not the token, is the identity boundary;
 *   3  one flight per address; ten callers share it; nobody's leaving cancels it;
 *   4  every envelope names its authority and source position;
 *   5  the core set is maintained with zero listeners;
 *   6  a committed receipt is adopted immediately, then read back — separately;
 *   7  a missed notice is repaired by the next return or explicit request;
 *   8  outage, refusal, missing, empty and tombstone stay distinct;
 *   9  an account switch clears state, cancels flights and excludes late answers;
 *  12  only the closed address grammar can ever be held.
 */

// ── addresses ─────────────────────────────────────────────────────────────────────

export type ResourceKind =
  | 'identity'
  | 'access/self'
  | 'access/entitlement'
  | 'access/members'
  | 'access/member'
  | 'access/invitations'
  | 'agents/index'
  | 'agent/authored'
  | 'skills/catalog'
  | 'skills/prepared'
  | 'skills/installed'
  | 'skills/query'
  | 'settings/widgets';

/**
 * One lane's policy. A lane has no cadence (DEC-034): the change triggers the read, and
 * a missed change waits for the person's return or the next explicit request. The one
 * dial that remains is whether a source topic announces the lane, kept as diagnostics
 * and intent.
 */
export type LanePolicy = Readonly<{
  /** Does a source topic announce this lane's changes? Diagnostics and intent. */
  noticeDriven: boolean;
}>;

/**
 * No lane here is an authorization decision. A local `access/*` answer is the
 * elevator's observation for presentation and coordination; enablement is decided
 * at the point of use, by the authority, against the presented credential (bill of
 * rights 11, contract §7). Staleness about a removal is tolerable precisely because
 * the local copy never grants anything.
 */
export const DEFAULT_LANES: Readonly<Record<ResourceKind, LanePolicy>> = Object.freeze({
  'identity': { noticeDriven: true },
  'access/self': { noticeDriven: true },
  'access/entitlement': { noticeDriven: true },
  // It decides which agent topics are watched at all.
  'agents/index': { noticeDriven: true },
  'skills/catalog': { noticeDriven: true },
  'skills/prepared': { noticeDriven: true },
  'skills/installed': { noticeDriven: true },
  'agent/authored': { noticeDriven: true },
  'access/members': { noticeDriven: true },
  'access/member': { noticeDriven: true },
  'access/invitations': { noticeDriven: true },
  // `user_settings` carries no account-notice trigger; every commit adopts its receipt.
  'settings/widgets': { noticeDriven: false },
  // A search result has no source that announces it: acquired on request, marked dirty
  // by a catalog move.
  'skills/query': { noticeDriven: false },
});

/** The core set: maintained while the owner is bound, whether or not anyone listens. */
export const CORE_ADDRESSES: readonly string[] = Object.freeze([
  'identity',
  'access/self',
  'access/entitlement',
  'agents/index',
  'skills/catalog',
  'skills/prepared',
]);

const ADDRESS_PATTERN = /^[a-z]+(?:\/[A-Za-z0-9_.:-]{1,128}){0,3}$/;

export function kindOf(address: string): ResourceKind | null {
  if (!ADDRESS_PATTERN.test(address)) return null;
  const parts = address.split('/');
  const [head, ...rest] = parts;
  if (head === 'identity' && rest.length === 0) return 'identity';
  if (head === 'access' && rest.length === 1) {
    if (rest[0] === 'self' || rest[0] === 'entitlement' || rest[0] === 'members' || rest[0] === 'invitations') {
      return `access/${rest[0]}` as ResourceKind;
    }
    return null;
  }
  if (head === 'access' && rest.length === 2 && rest[0] === 'member') return 'access/member';
  if (head === 'settings' && rest.length === 1 && rest[0] === 'widgets') return 'settings/widgets';
  if (head === 'agents' && rest.length === 1 && rest[0] === 'index') return 'agents/index';
  if (head === 'agent' && rest.length === 3 && rest[2] === 'authored') return 'agent/authored';
  if (head === 'skills' && rest.length === 1) {
    if (rest[0] === 'catalog' || rest[0] === 'prepared' || rest[0] === 'installed') {
      return `skills/${rest[0]}` as ResourceKind;
    }
    return null;
  }
  if (head === 'skills' && rest.length === 2 && rest[0] === 'query') return 'skills/query';
  return null;
}

function base64url(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Address builders. The query key preserves domain ORDER (contract §8). */
export const addresses = Object.freeze({
  authored: (homeRealmId: string, agentId: string): string => `agent/${homeRealmId}/${agentId}/authored`,
  member: (userId: string): string => `access/member/${userId}`,
  query: (ask: { q: string } | { domains: readonly string[] }): string => {
    const payload = 'domains' in ask ? { domains: [...ask.domains] } : { q: ask.q.trim() };
    return `skills/query/${base64url(JSON.stringify(payload, Object.keys(payload).sort()))}`;
  },
});

// ── envelope ──────────────────────────────────────────────────────────────────────

export type ResourceStatus = 'initializing' | 'ready' | 'updating' | 'disconnected' | 'denied' | 'missing';

export type ResourceError = Readonly<{ code: string; message: string; retryable: boolean; at: number }>;

export type PendingMutation = Readonly<{
  mutationId: string;
  command: string;
  expectedRevision: string | null;
  startedAt: number;
}>;

export type ResourceEnvelope<T = unknown> = Readonly<{
  address: string;
  kind: ResourceKind;
  schemaVersion: number;
  authority: string | null;
  versionKind: 'revision' | 'digest' | 'vector' | null;
  value: T | null;
  sourceVersion: string | null;
  observedAt: number | null;
  reconcileDueAt: number | null;
  validUntil: number | null;
  status: ResourceStatus;
  error: ResourceError | null;
  bindingEpoch: number;
  pendingMutation: PendingMutation | null;
}>;

// ── ports ─────────────────────────────────────────────────────────────────────────

export type SyncReason = 'bind' | 'scheduled' | 'notice' | 'manual' | 'ensure' | 'mutation' | 'wake';

export type SyncAsk = Readonly<{ address: string; known: string | null }>;

export type SyncOutcome = Readonly<{
  address: string;
  outcome: 'unchanged' | 'replaced' | 'tombstone' | 'denied' | 'missing' | 'error';
  envelope?: Readonly<{
    authority: string;
    version_kind: 'revision' | 'digest' | 'vector';
    source_version: string;
    observed_at: string;
    valid_until?: string | null;
    value: unknown;
  }>;
  error?: Readonly<{ code: string; message: string; retryable: boolean }>;
}>;

export type SyncResponse = Readonly<{ resources: readonly SyncOutcome[]; reads?: Readonly<Record<string, number>> }>;

export type MutationReceipt =
  /** Committed by the authority. `sourceVersion` is the committed position when the
   *  writer's receipt names one; `null` when the existing writer reports only the
   *  committed record, in which case the readback supplies the position.
   *
   *  `committedRevision` is the ORDERED position the authority committed at, for a
   *  writer whose route answers with the committed record but whose position the door
   *  cannot derive (the projection's version is `revision:digest`, and the digest is
   *  the authority's to compute — a door that recomputed it would be a second reading
   *  of one contract). It is not a source version and never becomes one; it feeds the
   *  same stale-answer floor a notice feeds, so a readback that departed before this
   *  commit cannot land an older record on top of the adopted value. Only meaningful
   *  on a `revision`-kind resource; ignored everywhere else. */
  | Readonly<{ ok: true; sourceVersion: string | null; value?: unknown; committedRevision?: number; observedAt?: number }>
  | Readonly<{ ok: false; conflict: true; currentSourceVersion: string | null; message: string }>
  | Readonly<{ ok: false; conflict?: false; code: string; message: string; retryable: boolean }>;

export type PermissionQuery = Readonly<{ permission: string } | { role: string }>;

/** Provider-owned presentation of the signed-in account, kept apart from canonical ids. */
export type IdentityPresentation = Readonly<{
  provider: string;
  user: Readonly<{ id: string; displayName: string; email: string | null; avatarUrl: string | null }>;
  /** `role` is the provider's membership role for display; the canonical role rides `access/self`. */
  organization: Readonly<{ id: string; name: string; role?: string | null }> | null;
}>;

export type MutationWriter = (input: Readonly<{
  address: string;
  command: string;
  payload: unknown;
  expectedRevision: string | null;
  mutationId: string;
  credential: string | null;
  signal: AbortSignal;
}>) => Promise<MutationReceipt>;

export type OwnerPorts = Readonly<{
  /** The batched projection read (POST /api/authority/state/sync). One call per batch. */
  sync(request: Readonly<{ reason: SyncReason; resources: readonly SyncAsk[] }>, context: Readonly<{ credential: string | null; signal: AbortSignal }>): Promise<SyncResponse>;
  /** The provider's own credential getter for one purpose. */
  credential(purpose: string, options: Readonly<{ skipCache: boolean }>): Promise<string | null>;
  /** Registered writers by command, e.g. `agent.identity.edit`. */
  writers?: Readonly<Record<string, MutationWriter>>;
  /** The provider's named permission answer (Clerk `has`). `null` when it cannot say. */
  permission?: (query: PermissionQuery) => boolean | null;
  /** The provider's presentation of the signed-in account. Merged into `identity`
   *  under `provider`, never mistaken for a canonical id. */
  presentation?: () => IdentityPresentation | null;
}>;

export type OwnerPolicy = Readonly<{
  lanes: Readonly<Record<ResourceKind, LanePolicy>>;
  noticeCoalesceMs: number;
  credentialMinValiditySeconds: number;
  /** The retry ladder for a failed read; the last rung repeats up to `maxRetries`. */
  backoffMs: readonly number[];
  backoffJitter: number;
  /** Failed reads are retried this many times while visible, then left for the next return. */
  maxRetries: number;
  /** A return refreshes held facts older than this; a quick look away and back costs nothing. */
  returnFreshnessMs: number;
  idleEvictMs: number;
  queryRetention: number;
  /** The purpose the projection read is made with. */
  syncCredentialPurpose: string;
}>;

/** The contract's implementation policy (§6, as amended by DEC-034). Initial choices, not measured optima. */
export const DEFAULT_POLICY: OwnerPolicy = Object.freeze({
  lanes: DEFAULT_LANES,
  noticeCoalesceMs: 250,
  credentialMinValiditySeconds: 10,
  backoffMs: Object.freeze([1_000, 2_000, 4_000, 8_000, 16_000, 30_000]),
  backoffJitter: 0.2,
  maxRetries: 10,
  returnFreshnessMs: 60_000,
  idleEvictMs: 30 * 60_000,
  queryRetention: 64,
  syncCredentialPurpose: 'runtime',
});

/** A partial policy, where `lanes` may retune one lane without restating the table. */
export type OwnerPolicyOverride = Partial<Omit<OwnerPolicy, 'lanes'>> & {
  lanes?: Partial<Record<ResourceKind, Partial<LanePolicy>>>;
};

export type OwnerClock = Readonly<{
  now(): number;
  schedule(fn: () => void, ms: number): unknown;
  cancel(handle: unknown): void;
  random?(): number;
}>;

export type LoginContext = Readonly<{
  provider: string;
  subject: string;
  sessionId: string | null;
  organizationSubject: string | null;
}>;

export type CredentialState = Readonly<{
  purpose: string;
  expiresAt: number | null;
  issuedAt: number | null;
  lastRenewedAt: number | null;
  renewing: boolean;
  error: ResourceError | null;
}>;

export type SourcePosition = Readonly<{
  sequence?: number;
  contentSha?: string | null;
  kind?: string;
  /** Account notices name which held resource moved. */
  facet?: string | null;
  agentId?: string | null;
  change?: string | null;
}>;

export type OwnerDiagnostics = Readonly<{
  bindingEpoch: number;
  login: 'signed-out' | 'signed-in';
  localReads: number;
  localHits: number;
  credentialMints: number;
  credentialRenewals: number;
  credentialFailures: number;
  syncRequests: number;
  syncFailures: number;
  authorityReads: Readonly<Record<string, number>>;
  noticesReceived: number;
  noticesApplied: number;
  noticesIgnored: number;
  reconciliations: Readonly<Record<string, number>>;
  lastReason: string | null;
  lastSourcePositions: Readonly<Record<string, string | null>>;
  held: number;
  /**
   * Per address, shaped like a query devtools panel (design §13.1.2): which key is
   * being hammered, by how many subscribers, and when it last fetched. `subscribers`
   * is the fan-out number this whole quest is about, made continuously observable.
   * Diagnostics, never gates: these describe behaviour and admit or refuse nothing.
   */
  perAddress: Readonly<Record<string, AddressDiagnostics>>;
}>;

export type AddressDiagnostics = Readonly<{
  /** Live local listeners on this address — the fan-out number, directly. */
  subscribers: number;
  /** When the last read for this address departed, and why. */
  lastFetchAt: number | null;
  lastReason: SyncReason | null;
  /** Dirty, or past its reconcile-due time. */
  stale: boolean;
  inFlight: boolean;
  status: ResourceStatus;
  sourceVersion: string | null;
}>;

// ── internals ─────────────────────────────────────────────────────────────────────

type Entry = {
  envelope: ResourceEnvelope;
  dirty: boolean;
  /** Bumped by every invalidation. A read captures it at departure; a response
   *  that returns to a moved counter cannot settle the entry — a successor read
   *  is owed. This is what keeps an older response from erasing a newer notice. */
  invalidation: number;
  /** The newest source REVISION a notice named for this entry, when the notice's
   *  position is comparable to the resource's own version (agent topics: the
   *  identity revision). A response carrying an older revision is never adopted. */
  noticedRevision: number | null;
  /** A committed write is evidence, not a notice hint. Retained across stale reads and errors. */
  committedRevision: number | null;
  /** How many answers in a row were refused for being behind a noticed revision.
   *  Bounded: after the limit the authority's answer is taken and the scheduled
   *  reconciliation repairs a notice that ran ahead of its own source. */
  staleRefusals: number;
  attempt: number;
  lastUsedAt: number;
  /** When the last read departed for this address, and why — diagnostics only. */
  lastFetchAt: number | null;
  lastReason: SyncReason | null;
  subscribers: Set<() => void>;
  waiters: Array<{ resolve: (envelope: ResourceEnvelope) => void }>;
  inFlight: boolean;
};

type Credential = {
  purpose: string;
  token: string | null;
  state: CredentialState;
  flight: Promise<string | null> | null;
};

type Deferred<T> = { promise: Promise<T>; resolve: (value: T) => void; reject: (error: unknown) => void };

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function decodeClaims(token: string): { exp: number | null; iat: number | null } {
  const segment = token.split('.')[1];
  if (!segment) return { exp: null, iat: null };
  try {
    const json = atob(segment.replace(/-/g, '+').replace(/_/g, '/'));
    const payload = JSON.parse(json) as { exp?: unknown; iat?: unknown };
    return {
      exp: typeof payload.exp === 'number' && Number.isFinite(payload.exp) ? payload.exp * 1000 : null,
      iat: typeof payload.iat === 'number' && Number.isFinite(payload.iat) ? payload.iat * 1000 : null,
    };
  } catch {
    return { exp: null, iat: null };
  }
}

function parseTopic(topic: string): { topicClass: string; realmId: string | null; scopeId: string | null } | null {
  const parts = topic.split('/');
  if (parts[0] !== 'v1') return null;
  if (parts.length === 3 && parts[1] === 'skill-platform' && parts[2] === 'platform') {
    return { topicClass: 'skill-platform', realmId: null, scopeId: null };
  }
  if (parts.length !== 4) return null;
  return { topicClass: parts[1], realmId: parts[2], scopeId: parts[3] };
}

/** A notice that runs ahead of its own source is repaired by the schedule, not by a loop. */
const MAX_STALE_REFUSALS = 2;

const defaultClock: OwnerClock = {
  now: () => Date.now(),
  schedule: (fn, ms) => setTimeout(fn, ms),
  cancel: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  random: Math.random,
};

// ── the owner ─────────────────────────────────────────────────────────────────────

/**
 * CARDINALITY — how many owners exist for one account (storm constraint 3).
 *
 * **One per app instance**: one per browser tab / React root, created by
 * `AccountOwnerProvider` at the identity root. Not one per component, drawer,
 * session or turn — but also NOT one per person: a person with five tabs open runs
 * five owners, and the engine runs a further one per process. There is no leader
 * election between tabs and none is wanted here.
 *
 * So the load this places on the authority is, per account, one batched projection
 * read per tab per change notice or return, and nothing while idle (DEC-034): there is
 * no fallback timer, so N owners share no wall-clock boundary to stampede on.
 *
 * Nothing here mints a version, and no path raises `errcode 40001`. Retryability is
 * a field this owner decides (`ResourceError.retryable`), never an instruction
 * broadcast to every pooler and retry middleware in the stack (storm constraint 2).
 * The `invalidation` counter below orders THIS process's own reads and nothing else:
 * never stored, never compared across processes, never a conflict authority
 * (storm constraint 4).
 */
export class AccountOwner {
  private readonly ports: OwnerPorts;
  private readonly policy: OwnerPolicy;
  private readonly clock: OwnerClock;

  private epoch = 0;
  private login: LoginContext | null = null;
  private readonly entries = new Map<string, Entry>();
  private readonly credentials = new Map<string, Credential>();
  private readonly globalListeners = new Set<() => void>();
  private revision = 0;

  private timer: unknown = undefined;
  private noticeTimer: unknown = undefined;
  private pendingNotice = new Map<string, SyncReason>();
  private pendingBatch: { reason: SyncReason; addresses: Set<string> } | null = null;
  private batchScheduled = false;
  private controllers = new Set<AbortController>();

  private counters = {
    localReads: 0, localHits: 0, credentialMints: 0, credentialRenewals: 0, credentialFailures: 0,
    syncRequests: 0, syncFailures: 0, noticesReceived: 0, noticesApplied: 0, noticesIgnored: 0,
  };
  private authorityReads: Record<string, number> = {};
  private reconciliations: Record<string, number> = {};
  private lastReason: string | null = null;

  /** False while the tab is hidden: nothing is scheduled, and the return catches up. */
  private foreground = true;
  /** Set by `applyFailure` while one answer is applied; a failed read owes no instant successor. */
  private readFailed = false;

  constructor(ports: OwnerPorts, policy: OwnerPolicyOverride = {}, clock?: OwnerClock) {
    this.ports = ports;
    const lanes: Record<string, LanePolicy> = { ...DEFAULT_LANES };
    for (const [kind, lane] of Object.entries(policy.lanes ?? {})) {
      if (lane) lanes[kind] = Object.freeze({ ...DEFAULT_LANES[kind as ResourceKind], ...lane });
    }
    this.policy = Object.freeze({
      ...DEFAULT_POLICY,
      ...policy,
      lanes: Object.freeze(lanes) as Readonly<Record<ResourceKind, LanePolicy>>,
    });
    this.clock = clock ?? defaultClock;
  }

  /** The lane policy in force for a kind. Read-only; diagnostics and callers may see it. */
  lane(kind: ResourceKind): LanePolicy {
    return this.policy.lanes[kind];
  }

  /**
   * Foreground/background. A hidden tab schedules nothing: the retry timer and the
   * notice coalescing timer are cancelled, and a notice that arrives meanwhile only
   * marks its fact dirty. The caller follows a return with `wake()`, which is what
   * refreshes; this only records where the person is looking.
   */
  setForeground(inForeground: boolean): void {
    if (this.foreground === inForeground) return;
    this.foreground = inForeground;
    if (inForeground) return;
    this.clearTimer();
    this.clearNoticeTimer();
  }

  // ── lifetime ─────────────────────────────────────────────────────────────────

  /** Establish (or replace) the owner's binding. Switching never waits for feature teardown. */
  bind(login: LoginContext): void {
    const same = this.login !== null && JSON.stringify(this.login) === JSON.stringify(login);
    if (same) return;
    this.teardown();
    this.login = login;
    this.epoch += 1;
    this.publish();
    for (const address of CORE_ADDRESSES) this.entryFor(address, true);
    this.enqueue([...CORE_ADDRESSES], 'bind');
  }

  /** End the owner's lifetime for this binding: clear, cancel, forget credentials. */
  close(): void {
    this.teardown();
    this.login = null;
    this.epoch += 1;
    this.publish();
  }

  get bindingEpoch(): number {
    return this.epoch;
  }

  get currentLogin(): LoginContext | null {
    return this.login;
  }

  private teardown(): void {
    for (const controller of this.controllers) controller.abort();
    this.controllers.clear();
    this.clearTimer();
    this.clearNoticeTimer();
    this.pendingNotice.clear();
    this.pendingBatch = null;
    for (const entry of this.entries.values()) {
      for (const waiter of entry.waiters) waiter.resolve(entry.envelope);
    }
    this.entries.clear();
    this.credentials.clear();
  }

  // ── local reads ──────────────────────────────────────────────────────────────

  /** Synchronous. Zero I/O. `undefined` when nothing is held at this address. */
  read<T = unknown>(address: string): ResourceEnvelope<T> | undefined {
    this.counters.localReads += 1;
    const entry = this.entries.get(address);
    if (!entry) return undefined;
    entry.lastUsedAt = this.clock.now();
    if (entry.envelope.value !== null) this.counters.localHits += 1;
    return entry.envelope as ResourceEnvelope<T>;
  }

  /** Local change subscription for one address. Never fetches and never opens a socket. */
  subscribe(address: string, listener: () => void): () => void {
    const entry = this.entryFor(address, false);
    entry.subscribers.add(listener);
    entry.lastUsedAt = this.clock.now();
    return () => {
      entry.subscribers.delete(listener);
      entry.lastUsedAt = this.clock.now();
    };
  }

  /** Subscription to any change (for a root store binding). */
  subscribeAll(listener: () => void): () => void {
    this.globalListeners.add(listener);
    return () => { this.globalListeners.delete(listener); };
  }

  /** The provider's named permission answer. Local, zero I/O; `null` until bound or unknown. */
  permission(query: PermissionQuery): boolean | null {
    if (!this.login || !this.ports.permission) return null;
    try {
      return this.ports.permission(query);
    } catch {
      return null;
    }
  }

  /**
   * The provider's presentation of the signed-in account (name, email, avatar,
   * organization display). Local, zero I/O; `null` until bound. This is the login
   * half of what a viewer district publishes — Clerk owns login (contract §1), the
   * canonical authorities own the person — kept apart from canonical ids.
   */
  presentation(): IdentityPresentation | null {
    if (!this.login || !this.ports.presentation) return null;
    try {
      return this.ports.presentation() ?? null;
    } catch {
      return null;
    }
  }

  /** The provider's presentation changed (name, avatar, organization display): re-publish identity. */
  refreshPresentation(): void {
    const entry = this.entries.get('identity');
    if (entry && entry.envelope.value !== null) {
      this.set(entry, { value: this.withPresentation(entry.envelope.value) });
      return;
    }
    // Nothing canonical held yet, but the presentation itself moved: anyone reading
    // `presentation()` (a district's login slice) must still hear about it.
    this.publish();
  }

  private withPresentation(value: unknown): unknown {
    const presentation = this.ports.presentation?.() ?? null;
    if (!presentation || typeof value !== 'object' || value === null) return value;
    return { ...(value as Record<string, unknown>), provider: presentation };
  }

  getRevision = (): number => this.revision;

  /** Every held envelope, for diagnostics and stores. Zero I/O. */
  snapshot(): ReadonlyMap<string, ResourceEnvelope> {
    const out = new Map<string, ResourceEnvelope>();
    for (const [address, entry] of this.entries) out.set(address, entry.envelope);
    return out;
  }

  // ── acquisition ──────────────────────────────────────────────────────────────

  /** Acquire a missing or dirty resource; otherwise return held state. One flight is shared. */
  ensure(address: string): Promise<ResourceEnvelope> {
    if (!this.login) return Promise.reject(new Error('The account owner is not bound.'));
    const kind = kindOf(address);
    if (!kind) return Promise.reject(new Error(`Address is outside the closed grammar: ${address}`));
    const entry = this.entryFor(address, false);
    entry.lastUsedAt = this.clock.now();
    const settled = entry.envelope.status !== 'initializing' && !entry.dirty && !entry.inFlight;
    if (settled) return Promise.resolve(entry.envelope);
    const waiter = deferred<ResourceEnvelope>();
    entry.waiters.push(waiter);
    if (!entry.inFlight) this.enqueue([address], entry.envelope.status === 'initializing' ? 'ensure' : 'notice');
    return waiter.promise;
  }

  /** Explicit freshness request; joins existing work; `reason` is visible in diagnostics. */
  reconcile(addressesToRefresh: readonly string[], reason: SyncReason): Promise<void> {
    if (!this.login) return Promise.resolve();
    const wanted = addressesToRefresh.filter((address) => kindOf(address) !== null);
    if (wanted.length === 0) return Promise.resolve();
    const waits: Promise<unknown>[] = [];
    for (const address of wanted) {
      const entry = this.entryFor(address, false);
      this.invalidate(entry);
      // An explicit request is an action: it starts the tries over.
      entry.attempt = 0;
      if (!entry.inFlight) {
        const waiter = deferred<ResourceEnvelope>();
        entry.waiters.push(waiter);
        waits.push(waiter.promise);
      }
    }
    this.enqueue(wanted, reason);
    return Promise.all(waits).then(() => undefined);
  }

  /**
   * The person returned (focus, visibility, reconnect): refresh once what a return owes,
   * with the retry count starting over. Never an unconditional reload — see `tick`.
   */
  wake(): void {
    if (!this.login) return;
    this.tick('wake');
  }

  // ── notices from above ───────────────────────────────────────────────────────

  /**
   * A trusted source-change input. Equal or older comparable positions do no read; a
   * notice during a read schedules a successor because the entry is marked dirty.
   */
  receiveNotice(topic: string, position: SourcePosition = {}): void {
    this.counters.noticesReceived += 1;
    if (!this.login) { this.counters.noticesIgnored += 1; return; }
    const parsed = parseTopic(topic);
    if (!parsed) { this.counters.noticesIgnored += 1; return; }
    const affected: string[] = [];
    switch (parsed.topicClass) {
      case 'account': {
        // The elevator's own downward route: the notice names which held resource moved.
        const facet = position.facet ?? null;
        switch (position.kind) {
          case 'account.identity_changed':
            affected.push('identity', 'access/self');
            break;
          case 'account.access_changed':
            if (facet === 'membership') affected.push('identity', 'access/self', 'access/entitlement');
            else if (facet === 'entitlement') affected.push('access/entitlement');
            else if (facet === 'members') {
              affected.push('access/members');
              for (const [address, entry] of this.entries) if (entry.envelope.kind === 'access/member') affected.push(address);
            }
            else if (facet === 'invitations') affected.push('access/invitations');
            else affected.push('access/self', 'access/entitlement');
            break;
          case 'account.roster_changed': {
            // Discovery: a newly granted or born agent reaches the INDEX without any
            // subscription to that agent; a held document is re-read or tombstoned.
            // The ledger's lifecycle trigger names the agent alias-first
            // (`coalesce(stable_id, id)`), so the id is resolved through the held
            // index the same way an agent-topic notice is.
            affected.push('agents/index');
            if (position.agentId) {
              for (const [address] of this.authoredEntriesFor(null, position.agentId)) affected.push(address);
            }
            break;
          }
          case 'account.skills_changed':
            if (facet === 'catalog') affected.push('skills/catalog');
            else if (facet === 'prepared') affected.push('skills/prepared');
            else if (facet === 'installed') affected.push('skills/installed');
            else affected.push('skills/catalog', 'skills/prepared', 'skills/installed');
            if (facet === 'catalog' || facet === null) {
              for (const [address, entry] of this.entries) {
                if (entry.envelope.kind === 'skills/query') {
                  this.invalidate(entry);
                  if (entry.subscribers.size > 0) affected.push(address);
                }
              }
            }
            break;
          default:
            this.counters.noticesIgnored += 1;
            return;
        }
        break;
      }
      case 'agent': {
        // The topic names the agent by whichever id the writer carried — the
        // allocated row id, or the legacy v5 alias a pre-allocation row still
        // carries in `stable_id` (ADR-0116; design §27). The door holds the
        // document under the ROW id, so the notice is resolved through the held
        // index before it is matched to an address; an address held under the
        // alias itself (an older ask) is matched too.
        const held = this.authoredEntriesFor(parsed.realmId ?? '', parsed.scopeId ?? '');
        let free = held.length > 0;
        for (const [address, entry] of held) {
          if (
            entry.envelope.versionKind === 'revision'
            && entry.envelope.sourceVersion !== null
            && typeof position.sequence === 'number'
          ) {
            const heldRevision = Number.parseInt(entry.envelope.sourceVersion.split(':')[0] ?? '', 10);
            if (Number.isFinite(heldRevision) && heldRevision >= position.sequence) {
              // Already at or beyond this position: the notice is free. Only a
              // revision position is ordered; a digest answers equality alone, and
              // parsing one as base ten truncates it to a small integer that would
              // silently drop the notice. When the position cannot be ordered the
              // notice is kept and the read decides.
              continue;
            }
          }
          free = false;
          if (typeof position.sequence === 'number') {
            entry.noticedRevision = Math.max(entry.noticedRevision ?? 0, position.sequence);
          }
          affected.push(address);
        }
        if (free) {
          this.counters.noticesIgnored += 1;
          return;
        }
        affected.push('agents/index');
        break;
      }
      case 'skill':
      case 'skill-platform': {
        affected.push('skills/catalog', 'skills/prepared');
        for (const [address, entry] of this.entries) {
          if (entry.envelope.kind === 'skills/query') {
            this.invalidate(entry);
            if (entry.subscribers.size > 0) affected.push(address);
          }
        }
        break;
      }
      case 'org': {
        affected.push('access/entitlement');
        for (const [address, entry] of this.entries) {
          const kind = entry.envelope.kind;
          if ((kind === 'access/members' || kind === 'access/member' || kind === 'access/invitations') && entry.subscribers.size > 0) {
            affected.push(address);
          }
        }
        break;
      }
      default:
        this.counters.noticesIgnored += 1;
        return;
    }
    this.counters.noticesApplied += 1;
    for (const address of affected) {
      const entry = this.entries.get(address);
      if (!entry) continue;
      this.invalidate(entry);
      this.pendingNotice.set(address, 'notice');
    }
    // A hidden tab only records the change; the return reads it (DEC-034).
    if (this.pendingNotice.size > 0 && this.noticeTimer === undefined && this.foreground) {
      this.noticeTimer = this.clock.schedule(() => {
        this.noticeTimer = undefined;
        const due = [...this.pendingNotice.keys()];
        this.pendingNotice.clear();
        this.enqueue(due, 'notice');
      }, this.policy.noticeCoalesceMs);
    }
  }

  /**
   * The held authored entries a notice about `agentId` names. The id a notice carries
   * may be the allocated row id or the legacy v5 alias a pre-allocation row keeps in
   * `stable_id` (ADR-0116); the held index knows both, so a notice under either id
   * reaches the document the door holds under the row id. Any entry already held
   * under the named id itself is included too. `realmId` narrows to one home realm
   * when the topic names it; a roster notice does not.
   */
  private authoredEntriesFor(realmId: string | null, agentId: string): Array<[string, Entry]> {
    const ids = new Set<string>([agentId]);
    const index = this.entries.get('agents/index')?.envelope.value as { agents?: unknown } | null | undefined;
    if (index && Array.isArray(index.agents)) {
      for (const raw of index.agents) {
        if (!raw || typeof raw !== 'object') continue;
        const row = raw as { id?: unknown; stable_id?: unknown };
        const rowId = typeof row.id === 'string' ? row.id : null;
        const alias = typeof row.stable_id === 'string' ? row.stable_id : null;
        if (rowId === agentId || alias === agentId) {
          if (rowId) ids.add(rowId);
          if (alias) ids.add(alias);
        }
      }
    }
    const out: Array<[string, Entry]> = [];
    for (const [address, entry] of this.entries) {
      if (entry.envelope.kind !== 'agent/authored') continue;
      const parts = address.split('/');
      if (realmId !== null && realmId !== '' && parts[1] !== realmId) continue;
      if (ids.has(parts[2] ?? '')) out.push([address, entry]);
    }
    return out;
  }

  // ── upward edits ─────────────────────────────────────────────────────────────

  /** Route a deliberate edit to its registered writer; adopt the committed receipt locally. */
  async mutate(address: string, command: string, payload: unknown, expectedRevision: string | null, mutationId: string): Promise<MutationReceipt> {
    if (!this.login) return { ok: false, code: 'not_bound', message: 'The account owner is not bound.', retryable: false };
    const kind = kindOf(address);
    if (!kind) return { ok: false, code: 'address_invalid', message: 'Address is outside the closed grammar.', retryable: false };
    const writer = this.ports.writers?.[command];
    if (!writer) return { ok: false, code: 'no_writer', message: `No writer is registered for ${command}.`, retryable: false };
    const epoch = this.epoch;
    const entry = this.entryFor(address, false);
    if (entry.envelope.pendingMutation) {
      return { ok: false, code: 'mutation_in_progress', message: 'Another edit to this resource is still committing.', retryable: true };
    }
    this.set(entry, { pendingMutation: { mutationId, command, expectedRevision, startedAt: this.clock.now() } });
    const controller = new AbortController();
    this.controllers.add(controller);
    try {
      const credential = await this.credential(this.policy.syncCredentialPurpose);
      if (epoch !== this.epoch) return { ok: false, code: 'binding_changed', message: 'The account changed during the edit.', retryable: false };
      const receipt = await writer({ address, command, payload, expectedRevision, mutationId, credential, signal: controller.signal });
      if (epoch !== this.epoch) return { ok: false, code: 'binding_changed', message: 'The account changed during the edit.', retryable: false };
      if (receipt.ok) {
        // Saved means committed by the authority. Adopt the receipt now; read back
        // separately. A writer whose receipt names no position leaves the position
        // unknown until the readback — the value is committed either way.
        //
        // Keep the authority's committed revision until its projection catches up.
        // Notice retry budgets may expire; a successful write cannot expire into
        // permission to replace the committed document with an older one.
        if (typeof receipt.committedRevision === 'number' && Number.isFinite(receipt.committedRevision)) {
          entry.committedRevision = Math.max(entry.committedRevision ?? 0, receipt.committedRevision);
        }
        this.set(entry, {
          value: receipt.value !== undefined ? receipt.value : entry.envelope.value,
          sourceVersion: receipt.sourceVersion ?? null,
          observedAt: receipt.observedAt ?? this.clock.now(),
          status: 'ready',
          error: null,
          pendingMutation: null,
        });
        this.invalidate(entry);
        this.enqueue([address], 'mutation');
        return receipt;
      }
      this.set(entry, { pendingMutation: null });
      if ('conflict' in receipt && receipt.conflict) {
        this.invalidate(entry);
        this.enqueue([address], 'mutation');
      }
      return receipt;
    } catch (error) {
      if (epoch === this.epoch) this.set(entry, { pendingMutation: null });
      return { ok: false, code: 'writer_failed', message: error instanceof Error ? error.message : String(error), retryable: true };
    } finally {
      this.controllers.delete(controller);
    }
  }

  // ── credentials ──────────────────────────────────────────────────────────────

  /** The private usable credential for `purpose`, or a shared renewal. Never expired. */
  async credential(purpose: string, minValiditySeconds: number = this.policy.credentialMinValiditySeconds): Promise<string | null> {
    if (!this.login) return null;
    const epoch = this.epoch;
    const holder = this.credentialFor(purpose);
    const now = this.clock.now();
    const required = Math.max(0, minValiditySeconds) * 1000;
    if (holder.token && holder.state.expiresAt !== null && holder.state.expiresAt - now > required) {
      return holder.token;
    }
    const token = await this.renew(holder, epoch);
    if (epoch !== this.epoch) return null;
    const after = this.clock.now();
    if (!token || holder.state.expiresAt === null || holder.state.expiresAt - after <= required) return null;
    return token;
  }

  credentialState(purpose: string): CredentialState | null {
    return this.credentials.get(purpose)?.state ?? null;
  }

  private credentialFor(purpose: string): Credential {
    let holder = this.credentials.get(purpose);
    if (!holder) {
      holder = {
        purpose,
        token: null,
        state: { purpose, expiresAt: null, issuedAt: null, lastRenewedAt: null, renewing: false, error: null },
        flight: null,
      };
      this.credentials.set(purpose, holder);
    }
    return holder;
  }

  private renew(holder: Credential, epoch: number): Promise<string | null> {
    if (holder.flight) return holder.flight;
    const flight = (async () => {
      holder.state = { ...holder.state, renewing: true };
      this.publish();
      try {
        const token = await this.ports.credential(holder.purpose, { skipCache: holder.token !== null });
        if (epoch !== this.epoch) return null;
        if (!token) throw new Error('Credential renewal unavailable.');
        const now = this.clock.now();
        const { exp, iat } = decodeClaims(token);
        if (exp === null) throw new Error('Credential has no valid expiry.');
        if (exp <= now) throw new Error('Credential renewal returned an expired token.');
        if (holder.token === null) this.counters.credentialMints += 1;
        else this.counters.credentialRenewals += 1;
        holder.token = token;
        holder.state = {
          ...holder.state,
          expiresAt: exp,
          issuedAt: iat,
          lastRenewedAt: now,
          renewing: false,
          error: null,
        };
        return token;
      } catch (error) {
        if (epoch !== this.epoch) return null;
        this.counters.credentialFailures += 1;
        const now = this.clock.now();
        // An expired credential is never handed out: the private bytes are dropped
        // the moment their expiry passes, and only the public metadata remains.
        if (holder.state.expiresAt !== null && holder.state.expiresAt <= now) holder.token = null;
        // No retry timer of its own: whoever needed the credential fails with it, and that
        // read's own bounded retry asks for a fresh one.
        holder.state = {
          ...holder.state,
          renewing: false,
          error: { code: 'renewal_failed', message: error instanceof Error ? error.message : String(error), retryable: true, at: now },
        };
        return null;
      } finally {
        if (epoch === this.epoch) {
          holder.flight = null;
          this.publish();
        }
      }
    })();
    holder.flight = flight;
    return flight;
  }

  // ── the batch ────────────────────────────────────────────────────────────────

  private enqueue(addressesToRead: readonly string[], reason: SyncReason): void {
    if (!this.login) return;
    if (!this.pendingBatch) this.pendingBatch = { reason, addresses: new Set() };
    for (const address of addressesToRead) {
      const entry = this.entries.get(address);
      if (!entry || entry.inFlight) continue;
      this.pendingBatch.addresses.add(address);
    }
    // A later, more specific reason wins over the scheduler's own.
    if (reason !== 'scheduled') this.pendingBatch.reason = reason;
    if (!this.batchScheduled) {
      this.batchScheduled = true;
      void Promise.resolve().then(() => {
        this.batchScheduled = false;
        const batch = this.pendingBatch;
        this.pendingBatch = null;
        if (batch && batch.addresses.size > 0) void this.send(batch.reason, [...batch.addresses]);
      });
    }
  }

  private async send(reason: SyncReason, addressesToRead: string[]): Promise<void> {
    const epoch = this.epoch;
    const asks: SyncAsk[] = [];
    // The invalidation each read departed at. A notice that lands while the read is
    // outstanding moves the counter; the response then settles nothing and owes a
    // successor, so an older answer can never erase a newer notification.
    const departed = new Map<string, number>();
    for (const address of addressesToRead) {
      const entry = this.entries.get(address);
      if (!entry || entry.inFlight) continue;
      entry.inFlight = true;
      entry.lastFetchAt = this.clock.now();
      entry.lastReason = reason;
      departed.set(address, entry.invalidation);
      if (entry.envelope.status !== 'initializing') this.set(entry, { status: 'updating' });
      asks.push({ address, known: entry.dirty ? null : entry.envelope.sourceVersion });
    }
    if (asks.length === 0) return;
    this.counters.syncRequests += 1;
    this.reconciliations[reason] = (this.reconciliations[reason] ?? 0) + 1;
    this.lastReason = reason;
    const controller = new AbortController();
    this.controllers.add(controller);
    let response: SyncResponse | null = null;
    let failure: unknown = null;
    try {
      const credential = await this.credential(this.policy.syncCredentialPurpose);
      if (epoch !== this.epoch) return;
      if (!credential) throw new Error('No usable credential for the projection read.');
      response = await this.ports.sync({ reason, resources: asks }, { credential, signal: controller.signal });
    } catch (error) {
      failure = error;
    } finally {
      this.controllers.delete(controller);
    }
    if (epoch !== this.epoch) return;
    const now = this.clock.now();
    if (response) {
      for (const [source, count] of Object.entries(response.reads ?? {})) {
        this.authorityReads[source] = (this.authorityReads[source] ?? 0) + count;
      }
    } else {
      this.counters.syncFailures += 1;
    }
    const outcomes = new Map<string, SyncOutcome>();
    for (const outcome of response?.resources ?? []) outcomes.set(outcome.address, outcome);
    for (const ask of asks) {
      const entry = this.entries.get(ask.address);
      if (!entry) continue;
      entry.inFlight = false;
      const moved = entry.invalidation !== departed.get(ask.address);
      const outcome = outcomes.get(ask.address);
      this.readFailed = false;
      if (!response || !outcome) {
        this.applyFailure(entry, now, {
          code: response ? 'not_answered' : 'sync_failed',
          message: failure instanceof Error ? failure.message : response ? 'the batch did not answer this address' : String(failure),
          retryable: true,
        });
      } else {
        this.applyOutcome(entry, outcome, now);
        // The read answers the position it departed at. It settles the entry only
        // if nothing invalidated it meanwhile and it did not answer BEHIND a
        // noticed revision; otherwise the entry stays dirty.
        if (outcome.outcome !== 'error' && !moved && entry.noticedRevision === null && entry.committedRevision === null) entry.dirty = false;
      }
      // A FAILED read buys no immediate successor: the owed notice stays (the entry is
      // dirty and overdue), and the bounded, visible-only retry or the next return or
      // action reads it. Without this a failing transport spun with no time passing.
      if (!this.readFailed && (moved || entry.noticedRevision !== null) && entry.envelope.status !== 'denied') {
        // A notice arrived during the read: it buys exactly one successor. A burst
        // of notices shares the same dirty flag and converges on that one read.
        this.enqueue([ask.address], 'notice');
      }
      // Waiters are answered by the read they joined; a successor is a new flight.
      const waiters = entry.waiters.splice(0);
      for (const waiter of waiters) waiter.resolve(entry.envelope);
    }
    this.evict(now);
    this.publish();
    this.arm();
  }

  private applyOutcome(entry: Entry, outcome: SyncOutcome, now: number): void {
    const kind = entry.envelope.kind;
    // An answered read leaves nothing due: the notice or the return carries the next one.
    const due = null;
    // A noticed revision is consumed by this answer unless the answer is provably
    // behind it (checked in `replaced` below). Every other outcome is the authority's
    // own word about the resource and stands.
    const noticed = entry.noticedRevision;
    entry.noticedRevision = null;
    // The refusal budget belongs to ONE disagreement between a notice and an answer.
    // Any outcome that settles the entry ends that disagreement, so the next one
    // starts from a full budget rather than a used-up one.
    if (outcome.outcome !== 'replaced') entry.staleRefusals = 0;
    switch (outcome.outcome) {
      case 'unchanged':
        entry.attempt = 0;
        this.set(entry, { status: 'ready', error: null, observedAt: now, reconcileDueAt: due });
        return;
      case 'replaced': {
        const envelope = outcome.envelope;
        if (!envelope) {
          this.applyFailure(entry, now, { code: 'envelope_missing', message: 'replaced without an envelope', retryable: true });
          return;
        }
        if (entry.committedRevision !== null && envelope.version_kind === 'revision') {
          const answered = Number.parseInt(envelope.source_version.split(':')[0] ?? '', 10);
          if (!Number.isFinite(answered) || answered < entry.committedRevision) {
            if (entry.staleRefusals < MAX_STALE_REFUSALS) {
              entry.noticedRevision = Math.max(noticed ?? 0, entry.committedRevision);
              entry.staleRefusals += 1;
            } else {
              // Stop immediate retries, retain the committed value and let the
              // existing recovery schedule or next explicit read try again.
              this.applyFailure(entry, now, {
                code: 'projection_behind_commit', message: 'The projection has not reached the committed revision.', retryable: true,
              });
            }
            return;
          }
          entry.committedRevision = null;
        }
        if (noticed !== null && envelope.version_kind === 'revision') {
          const answered = Number.parseInt(envelope.source_version.split(':')[0] ?? '', 10);
          if (Number.isFinite(answered) && answered < noticed && entry.staleRefusals < MAX_STALE_REFUSALS) {
            // An older response never lands on a newer notification: the held
            // value stands, the entry stays dirty, and one successor read follows.
            entry.noticedRevision = noticed;
            entry.staleRefusals += 1;
            entry.attempt = 0;
            return;
          }
        }
        entry.staleRefusals = 0;
        entry.attempt = 0;
        this.set(entry, {
          authority: envelope.authority,
          versionKind: envelope.version_kind,
          value: kind === 'identity' ? this.withPresentation(envelope.value) : envelope.value,
          sourceVersion: envelope.source_version,
          observedAt: now,
          validUntil: envelope.valid_until ? Date.parse(envelope.valid_until) : null,
          reconcileDueAt: due,
          status: 'ready',
          error: null,
        });
        return;
      }
      case 'tombstone':
      case 'missing':
        entry.committedRevision = null;
        entry.attempt = 0;
        this.set(entry, {
          value: null,
          sourceVersion: null,
          observedAt: now,
          reconcileDueAt: due,
          status: 'missing',
          error: outcome.error ? { ...outcome.error, at: now } : null,
        });
        return;
      case 'denied':
        entry.committedRevision = null;
        entry.attempt = 0;
        this.set(entry, {
          value: null,
          sourceVersion: null,
          observedAt: now,
          reconcileDueAt: due,
          status: 'denied',
          error: outcome.error ? { ...outcome.error, at: now } : { code: 'denied', message: 'refused', retryable: false, at: now },
        });
        return;
      case 'error':
      default:
        this.applyFailure(entry, now, outcome.error ?? { code: 'unclassified', message: 'the reader did not say why', retryable: true });
    }
  }

  private applyFailure(entry: Entry, now: number, error: { code: string; message: string; retryable: boolean }): void {
    // Retained stale data keeps its last observation and gains the error; it is never relabelled current.
    // `retryable` is the owner's own decision, carried as a field. It is never an
    // errcode handed to the stack to obey (storm constraint 2).
    //
    // A retryable failure is due again after a short backoff, but only while the tab is
    // visible and only `maxRetries` times (DEC-034). After that `reconcileDueAt` stays at
    // the failure's own time, so the entry is simply overdue: the next return (`wake`) or
    // explicit request reads it, and the status keeps saying `disconnected`.
    this.readFailed = true;
    const tries = entry.attempt + 1;
    const due = error.retryable
      ? tries < this.policy.maxRetries ? now + this.backoff(entry.attempt) : now
      : null;
    entry.attempt = tries;
    this.set(entry, {
      status: entry.envelope.value !== null ? 'disconnected' : entry.envelope.status === 'initializing' ? 'disconnected' : entry.envelope.status,
      error: { ...error, at: now },
      reconcileDueAt: due,
    });
  }

  /** Out of tries: still overdue, but no timer reads it again. */
  private exhausted(entry: Entry): boolean {
    return entry.attempt >= this.policy.maxRetries;
  }

  private backoff(attempt: number): number {
    const steps = this.policy.backoffMs;
    const base = steps[Math.min(attempt, steps.length - 1)] ?? 1_000;
    const random = this.clock.random ?? Math.random;
    return Math.round(base * (1 + this.policy.backoffJitter * random()));
  }

  // ── the scheduler: return and retry only ────────────────────────────────────

  /**
   * `wake` is a return: refresh the facts a person is looking at or the app must have
   * (the core set and anything with a subscriber) that are older than the return
   * freshness window, plus anything that failed or is overdue. Held facts nobody is
   * looking at are only marked dirty, so the next `ensure` reads them. Facts the notice
   * path deferred while the tab was hidden are flushed here.
   *
   * `scheduled` is the bounded retry of a failed read, and runs only while visible.
   */
  private tick(reason: SyncReason): void {
    if (!this.login) return;
    const now = this.clock.now();
    this.evict(now);
    const due: string[] = [];
    if (reason === 'wake') {
      const deferred = [...this.pendingNotice.keys()];
      this.pendingNotice.clear();
      this.clearNoticeTimer();
      for (const address of deferred) if (this.entries.has(address)) due.push(address);
    }
    for (const [address, entry] of this.entries) {
      if (entry.inFlight || due.includes(address)) continue;
      const at = entry.envelope.reconcileDueAt;
      const overdue = at !== null && at <= now;
      if (reason !== 'wake') {
        if (this.foreground && overdue && !this.exhausted(entry)) due.push(address);
        continue;
      }
      if (overdue) {
        entry.attempt = 0;
        due.push(address);
        continue;
      }
      const looked = CORE_ADDRESSES.includes(address) || entry.subscribers.size > 0;
      const observed = entry.envelope.observedAt;
      const stale = observed === null || now - observed >= this.policy.returnFreshnessMs;
      if (!stale || entry.envelope.status === 'initializing') continue;
      if (looked) due.push(address);
      else if (!entry.dirty) this.invalidate(entry);
    }
    if (due.length > 0) this.enqueue(due, reason);
    this.arm();
  }

  /** The retry timer: armed only while visible, only for entries with tries left. */
  private arm(): void {
    this.clearTimer();
    if (!this.login || !this.foreground) return;
    const now = this.clock.now();
    let next: number | null = null;
    for (const entry of this.entries.values()) {
      if (entry.inFlight || this.exhausted(entry)) continue;
      const at = entry.envelope.reconcileDueAt;
      if (at !== null && (next === null || at < next)) next = at;
    }
    if (next === null) return;
    this.timer = this.clock.schedule(() => {
      this.timer = undefined;
      this.tick('scheduled');
    }, Math.max(1, next - now));
  }

  private evict(now: number): void {
    const queries: Array<[string, Entry]> = [];
    for (const [address, entry] of this.entries) {
      if (CORE_ADDRESSES.includes(address)) continue;
      if (entry.subscribers.size > 0 || entry.inFlight || entry.waiters.length > 0 || entry.envelope.pendingMutation) continue;
      if (entry.envelope.kind === 'skills/query') { queries.push([address, entry]); continue; }
      if (now - entry.lastUsedAt >= this.policy.idleEvictMs) this.entries.delete(address);
    }
    if (queries.length > this.policy.queryRetention) {
      queries.sort((a, b) => a[1].lastUsedAt - b[1].lastUsedAt);
      for (const [address] of queries.slice(0, queries.length - this.policy.queryRetention)) this.entries.delete(address);
    }
  }

  private clearTimer(): void {
    if (this.timer !== undefined) this.clock.cancel(this.timer);
    this.timer = undefined;
  }

  private clearNoticeTimer(): void {
    if (this.noticeTimer !== undefined) this.clock.cancel(this.noticeTimer);
    this.noticeTimer = undefined;
  }

  // ── entries ──────────────────────────────────────────────────────────────────

  private entryFor(address: string, core: boolean): Entry {
    let entry = this.entries.get(address);
    if (entry) return entry;
    const kind = kindOf(address);
    if (!kind) throw new Error(`Address is outside the closed grammar: ${address}`);
    entry = {
      envelope: Object.freeze({
        address, kind, schemaVersion: 1, authority: null, versionKind: null, value: null, sourceVersion: null,
        observedAt: null, reconcileDueAt: null, validUntil: null, status: 'initializing', error: null,
        bindingEpoch: this.epoch, pendingMutation: null,
      }),
      dirty: core,
      invalidation: 0,
      noticedRevision: null,
      committedRevision: null,
      staleRefusals: 0,
      attempt: 0,
      lastUsedAt: this.clock.now(),
      lastFetchAt: null,
      lastReason: null,
      subscribers: new Set(),
      waiters: [],
      inFlight: false,
    };
    this.entries.set(address, entry);
    return entry;
  }

  /** Mark an entry stale. Bumps the counter an outstanding read must return to. */
  private invalidate(entry: Entry): void {
    entry.dirty = true;
    entry.invalidation += 1;
  }

  private set(entry: Entry, patch: Partial<ResourceEnvelope>): void {
    entry.envelope = Object.freeze({ ...entry.envelope, ...patch, bindingEpoch: this.epoch });
    this.revision += 1;
    for (const listener of entry.subscribers) listener();
    for (const listener of this.globalListeners) listener();
  }

  private publish(): void {
    this.revision += 1;
    for (const listener of this.globalListeners) listener();
  }

  // ── diagnostics ──────────────────────────────────────────────────────────────

  diagnostics(): OwnerDiagnostics {
    const positions: Record<string, string | null> = {};
    const perAddress: Record<string, AddressDiagnostics> = {};
    const now = this.clock.now();
    for (const [address, entry] of this.entries) {
      positions[address] = entry.envelope.sourceVersion;
      const due = entry.envelope.reconcileDueAt;
      perAddress[address] = Object.freeze({
        subscribers: entry.subscribers.size,
        lastFetchAt: entry.lastFetchAt,
        lastReason: entry.lastReason,
        stale: entry.dirty || (due !== null && due <= now),
        inFlight: entry.inFlight,
        status: entry.envelope.status,
        sourceVersion: entry.envelope.sourceVersion,
      });
    }
    return Object.freeze({
      bindingEpoch: this.epoch,
      login: this.login ? 'signed-in' : 'signed-out',
      ...this.counters,
      authorityReads: { ...this.authorityReads },
      reconciliations: { ...this.reconciliations },
      lastReason: this.lastReason,
      lastSourcePositions: positions,
      held: this.entries.size,
      perAddress: Object.freeze(perAddress),
    });
  }
}
