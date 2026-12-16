// Lifted from: Saint Elmo Systems
// Mode: verbatim
// Modifications: none
import { isAgentCreationDraft, type AgentCreationDraft } from '@/usecases/birth/agent-creation';
import { WHOLE_TURN, occurrenceKey, type AgentEndpoint, type Turn } from '@/lib/domain/types';
import { sessionScopeFromKey, sessionScopeKey } from '../sessions/session-scope.ts';

// Schema 3 replaces every persisted bare session id with the collision-free
// `(endpoint, session)` scope. Version numbers remain monotonic because v1/v2
// records exist in browsers and must be migrated fail-closed.
export const FIRE_WORKSPACE_CACHE_SCHEMA_VERSION = 3 as const;
const FIRE_WORKSPACE_DB_NAME = 'saint-elmo-fire-workspace';
// Fence stale bundles that still open/write bare-session cache records.
const FIRE_WORKSPACE_DB_VERSION = 3;
const FIRE_WORKSPACE_STORE = 'workspaces';
export const DEFAULT_TRANSCRIPT_CACHE_LIMIT = 50;
const DEFAULT_SESSION_SUMMARY_LIMIT_PER_ENDPOINT = 250;

/**
 * The liveness/lifecycle the runtime itself reported for a native row, exactly
 * as the engine projects it (`NativeSessionState.to_wire`). Present only when
 * the runtime's reader actually observed — a row without it is "nobody could
 * say", never "ended" (ADR-0041 rule 7).
 */
export type FireNativeSessionState = {
  liveness: 'live' | 'ended' | 'unknown';
  lifecycle: string;
  parent_native_session_id?: string | null;
  native_lifecycle?: string | null;
  native_entrypoint?: string | null;
  runtime_version?: string | null;
  observed_at: string;
};

export type FireSessionSummary = {
  id: string;
  /**
   * Named by the canonical Agent reader; ABSENT on a runtime-door row, whose
   * authority is the provider's own store and which carries `origin` and
   * `native_session_id` instead. Until 2026-09-17 the validator demanded both,
   * so the first held door session condemned the entire workspace record:
   * every save silently skipped, every restore refused — transcripts and
   * drafts included — for as long as one door row was on screen.
   */
  agent?: string;
  provider?: string;
  title: string | null;
  preview?: string | null;
  started_at: number | string | null;
  updated_at: number | string | null;
  turn_count: number | null;
  native?: unknown;
  /**
   * WHICH provider-native thread this row is — the engine's own
   * `native_session_id`, which every runtime-door listing has always carried
   * and this type had no name for, so it was dropped on the way into the cache.
   *
   * It is not decoration. `id` is DERIVED from (realm, door, native thread), so
   * carrying the thread back on a transcript read lets the engine resolve the
   * exact session the person selected instead of re-deriving it against a fresh
   * first page of discovery — which is why a session further back than page one
   * could be listed, clicked, and then 404.
   *
   * Absent for a canonical Agent conversation, which has no provider thread at
   * all. Optional on the persisted record too: a cache written by an older
   * bundle simply carries none, and the read falls back to exactly today's
   * behavior.
   */
  native_session_id?: string | null;
  /**
   * Which authority a runtime-door row came from: `available` (listed by the
   * runtime, never spoken to through Fire), `attached` (bound durably) or
   * `born` (minted by Fire). Provenance, not a category to render.
   */
  origin?: string | null;
  /** The runtime's own liveness for this row, when it reported one. */
  native_state?: FireNativeSessionState | null;
};

export type FireComposerContent = {
  value: string;
  attachments: { path: string; name: string }[];
};

export type FireComposerDraft = FireComposerContent & {
  /** Immutable backup retained until the transport explicitly accepts it. */
  pendingSubmission?: FireComposerContent;
  /**
   * The gesture key (`gesture:<uuid>`) of the send {@link pendingSubmission}
   * waits on, stamped when the door mints it. It is what lets a restore tell
   * a prompt the engine ADMITTED — its admitted row carries the same key — from
   * one that never left: the first must never come back as a draft (the person
   * would send it twice), the second must never be dropped.
   */
  pendingCorrelationKey?: string;
  /**
   * `unknown`: the gesture of {@link pendingSubmission} LEFT this device and no
   * answer said what became of it — a page killed mid-send, a response lost
   * after the engine may have admitted it. Those words are neither a draft nor
   * a sent prompt until a read of the canonical record says which: the
   * composer shows them as "may already have been sent — checking" and offers
   * no Send for them. Admitted, they leave; not admitted, they become a draft
   * again, still carrying their key ({@link resend}).
   */
  pendingOutcome?: 'unknown';
  /**
   * The key of a gesture a read found NOT admitted, and the words it carried.
   * Sending exactly those words again is the same gesture, so it reuses the
   * key: if the first delivery was admitted after that read, the engine
   * answers with that turn instead of running a second one. `unconfirmed`:
   * no read answered at all (none in the bounded wait, or an engine without
   * the read), so the composer says it could not confirm them.
   */
  resend?: { correlationKey: string; content: FireComposerContent; unconfirmed?: true };
  /**
   * Durable backup for a delivery that is in flight into a RUNNING turn.
   *
   * It held a bare string while the carrier underneath it was text alone. A
   * delivery now carries attachments too, so restoring one has to restore the
   * whole thing — a partial restore leaves the person looking at half of what
   * they sent, with no way to tell which half the runtime has.
   */
  pendingSteer?: FireComposerContent;
};

function copyComposerContent(content: FireComposerContent): FireComposerContent {
  return {
    value: content.value,
    attachments: content.attachments.map((attachment) => ({ ...attachment })),
  };
}

export function mergeComposerContent(
  older: FireComposerContent,
  newer: FireComposerContent,
): FireComposerContent {
  const value = older.value && newer.value
    ? `${older.value}\n${newer.value}`
    : older.value || newer.value;
  const attachments: FireComposerContent['attachments'] = [];
  const seen = new Set<string>();
  for (const attachment of [...older.attachments, ...newer.attachments]) {
    const key = JSON.stringify([attachment.path, attachment.name]);
    if (seen.has(key)) continue;
    seen.add(key);
    attachments.push({ ...attachment });
  }
  return { value, attachments };
}

/**
 * Make interrupted sends and steers visible again when a workspace is loaded.
 *
 * A submission that names its gesture key is KEPT as it is, key and all: only
 * the admitted transcript can say whether it went, and that is decided where
 * the transcript is known ({@link settleKeyedComposerDraft}).
 */
export function recoverPendingComposerDraft(draft: FireComposerDraft): FireComposerDraft {
  const keyed = draft.pendingSubmission && draft.pendingCorrelationKey
    ? { pendingSubmission: copyComposerContent(draft.pendingSubmission), pendingCorrelationKey: draft.pendingCorrelationKey }
    : null;
  let recovered: FireComposerDraft = copyComposerContent(draft);
  if (draft.pendingSteer) {
    // Tolerate the shape this field used to hold: a snapshot written before
    // deliveries could carry attachments is still a real interrupted delivery,
    // and dropping it to avoid a type mismatch would lose the person's words.
    const pending = typeof draft.pendingSteer === 'string'
      ? { value: draft.pendingSteer, attachments: [] }
      : draft.pendingSteer;
    recovered = mergeComposerContent(pending, recovered);
  }
  if (keyed) return { ...recovered, ...keyed };
  if (draft.pendingSubmission) {
    recovered = mergeComposerContent(draft.pendingSubmission, recovered);
  }
  return recovered;
}

/** The gesture keys of every prompt these rows show as ADMITTED by the engine. */
export function admittedCorrelationKeys(transcripts: Iterable<readonly Turn[]>): Set<string> {
  const keys = new Set<string>();
  for (const rows of transcripts) {
    for (const row of rows) {
      const key = row.input?.correlationKey;
      if (row.speaker === 'operator' && !row.pending && row.turnId && typeof key === 'string') keys.add(key);
    }
  }
  return keys;
}

/**
 * Settle a restored draft's keyed submission against what this device knows
 * was admitted. Admitted: the submission is gone — it is in the conversation,
 * and offering it again invites a second send. Not (yet) known admitted: kept
 * as it is, unless `final`, when it is made visible again exactly as an
 * unkeyed one always was. Never dropped without the admission.
 */
export function settleKeyedComposerDraft(
  draft: FireComposerDraft,
  admitted: ReadonlySet<string>,
  final: boolean,
): FireComposerDraft {
  const key = draft.pendingCorrelationKey;
  if (!key || !draft.pendingSubmission) return draft;
  const { pendingSubmission, pendingCorrelationKey: _key, pendingOutcome, ...rest } = draft;
  if (admitted.has(key)) return rest;
  // Words that LEFT the device are not settled by what this device happens to
  // hold: only a read of the canonical record may turn them back into a draft.
  if (!final || pendingOutcome === 'unknown') return draft;
  return { ...rest, ...mergeComposerContent(pendingSubmission, rest) };
}

/** {@link settleKeyedComposerDraft} over a draft map; the same map when nothing moved. */
export function settleComposerDrafts(
  drafts: Record<string, FireComposerDraft>,
  admitted: ReadonlySet<string>,
  final: boolean,
  only: (scope: string, draft: FireComposerDraft) => boolean = () => true,
): Record<string, FireComposerDraft> {
  let next = drafts;
  for (const [scope, draft] of Object.entries(drafts)) {
    if (!only(scope, draft)) continue;
    const settled = settleKeyedComposerDraft(draft, admitted, final);
    if (settled === draft) continue;
    if (next === drafts) next = { ...drafts };
    next[scope] = settled;
  }
  return next;
}

export type FireWorkspaceSnapshot = {
  schemaVersion: typeof FIRE_WORKSPACE_CACHE_SCHEMA_VERSION;
  selectedEndpoint: AgentEndpoint;
  activeSessionByEndpoint: Record<AgentEndpoint, string>;
  sessionsByEndpoint: Record<AgentEndpoint, FireSessionSummary[]>;
  sessionCursorByEndpoint: Record<AgentEndpoint, string | null>;
  transcripts: Record<string, Turn[]>;
  draftsBySession: Record<string, FireComposerDraft>;
  agentCreationBySession?: Record<string, AgentCreationDraft>;
  /** Scope key -> its redundant endpoint witness, never bare session id -> endpoint. */
  sessionEndpointByScope: Record<string, AgentEndpoint>;
  transcriptTouchedAt: Record<string, number>;
  /**
   * Scope key -> the highest DURABLE per-session sequence this device has
   * proven continuity through (the catch-up page's own cursor — never a
   * topic position, never derived locally). Optional within schema v3:
   * an older deployed bundle passes it through untouched on load (every
   * reshape spreads the snapshot) and simply omits it from its own saves —
   * losing a cursor only costs one full read, never history.
   */
  sessionDurableCursorByScope?: Record<string, number>;
  updatedAt: number;
};

type StoredWorkspace = {
  namespace: string;
  snapshot: FireWorkspaceSnapshot;
};

export function createNamespaceSaveQueue<T>(
  writer: (namespace: string, value: T) => Promise<void>,
) {
  const queues = new Map<string, Promise<void>>();
  return {
    async enqueue(namespace: string, value: T): Promise<void> {
      const previous = queues.get(namespace) ?? Promise.resolve();
      const queued = previous.catch(() => {}).then(() => writer(namespace, value));
      queues.set(namespace, queued);
      try {
        await queued;
      } finally {
        if (queues.get(namespace) === queued) queues.delete(namespace);
      }
    },
    async wait(namespace: string): Promise<void> {
      await (queues.get(namespace) ?? Promise.resolve()).catch(() => {});
    },
  };
}

export function fireWorkspaceNamespace({
  userId,
  orgId,
}: {
  userId: string;
  orgId?: string | null;
}): string {
  return JSON.stringify([
    'fire-workspace',
    userId,
    orgId ? { kind: 'organization', id: orgId } : { kind: 'personal' },
  ]);
}

function pickAuthorized<T>(
  source: Record<string, T>,
  authorized: ReadonlySet<string>,
): Record<string, T> {
  return Object.fromEntries(
    Object.entries(source).filter(([endpoint]) => authorized.has(endpoint)),
  );
}

export function reconcileFireWorkspaceSnapshot(
  snapshot: FireWorkspaceSnapshot,
  authorizedEndpoints: readonly AgentEndpoint[],
): FireWorkspaceSnapshot {
  const authorized = new Set<string>(authorizedEndpoints);
  const selectedEndpoint = authorized.has(snapshot.selectedEndpoint)
    ? snapshot.selectedEndpoint
    : authorizedEndpoints[0] ?? '';
  const sessionEndpointByScope = Object.fromEntries(
    Object.entries(snapshot.sessionEndpointByScope).filter(([scope, endpoint]) => {
      const owner = sessionScopeFromKey(scope);
      return authorized.has(endpoint) && owner?.endpoint === endpoint;
    }),
  );
  const authorizedScopes = new Set(Object.keys(sessionEndpointByScope));
  const pickAuthorizedSession = <T>(source: Record<string, T>): Record<string, T> =>
    Object.fromEntries(
      Object.entries(source).filter(([scope]) => authorizedScopes.has(scope)),
    );

  return {
    ...snapshot,
    selectedEndpoint,
    activeSessionByEndpoint: pickAuthorized(snapshot.activeSessionByEndpoint, authorized),
    sessionsByEndpoint: pickAuthorized(snapshot.sessionsByEndpoint, authorized),
    sessionCursorByEndpoint: pickAuthorized(snapshot.sessionCursorByEndpoint, authorized),
    transcripts: pickAuthorizedSession(snapshot.transcripts),
    draftsBySession: Object.fromEntries(
      Object.entries(pickAuthorizedSession(snapshot.draftsBySession)).map(([sessionId, draft]) => [
        sessionId,
        recoverPendingComposerDraft(draft),
      ]),
    ),
    agentCreationBySession: pickAuthorizedSession(snapshot.agentCreationBySession ?? {}),
    sessionEndpointByScope,
    transcriptTouchedAt: pickAuthorizedSession(snapshot.transcriptTouchedAt),
    ...(snapshot.sessionDurableCursorByScope
      ? { sessionDurableCursorByScope: pickAuthorizedSession(snapshot.sessionDurableCursorByScope) }
      : {}),
  };
}

/**
 * Apply restored scope-keyed slots WITHOUT overwriting endpoints the operator
 * authored while the read was in flight.
 *
 * The workspace restore is asynchronous. It was guarded for cancellation and
 * for realm and for nothing else, so a `newSession` that landed mid-read was
 * silently undone: the restore replaced the transcript map wholesale and put
 * the cached session back under the pane. A new session is an identity
 * boundary, not a visual reset — a cache read that started BEFORE the operator
 * created a session cannot be evidence about that session.
 *
 * Scope keys carry their own endpoint (`sessionScopeKey`), so the rule is
 * expressible without a second bookkeeping map: restored slots win everywhere
 * except under an operator-authored endpoint, which keeps whatever is live.
 * A scope key that does not decode is not attributable to an endpoint and is
 * left to the restore, exactly as before.
 */
export function restoredScopesExceptOperatorEndpoints<T>(
  restored: Readonly<Record<string, T>>,
  current: Readonly<Record<string, T>>,
  operatorAuthoredEndpoints: ReadonlySet<AgentEndpoint>,
): Record<string, T> {
  if (operatorAuthoredEndpoints.size === 0) return { ...restored };
  const ownedByOperator = (scope: string): boolean => {
    const owner = sessionScopeFromKey(scope)?.endpoint;
    return owner !== undefined && operatorAuthoredEndpoints.has(owner);
  };
  const next: Record<string, T> = {};
  for (const [scope, value] of Object.entries(restored)) {
    if (ownedByOperator(scope)) continue;
    next[scope] = value;
  }
  for (const [scope, value] of Object.entries(current)) {
    if (ownedByOperator(scope)) next[scope] = value;
  }
  return next;
}

function speakerKey(turn: Turn): string {
  return turn.speaker === 'operator' ? 'operator' : turn.speaker.endpoint;
}

function transcriptFingerprint(turn: Turn): string {
  return `${speakerKey(turn)}\u0000${turn.content}`;
}

/**
 * HOW FAR an authoritative read is entitled to speak.
 *
 * The engine states this per page (`jarvis.claude_code_native._page_items`);
 * nothing here infers it. `itemsBefore`/`itemsAfter` are how many rows of the
 * conversation lie outside this page on each side — a page with zero on both
 * sides is a full read and needs no coverage at all.
 */
export type TranscriptCoverage = Readonly<{
  itemsBefore: number;
  itemsAfter: number;
}>;

/**
 * Merge a bounded authoritative page into the cached transcript.
 *
 * The join is the row's OWN id, which for a provider-native row is the
 * provider's own item id — stable across reads because the provider minted it,
 * and the only identity the two sides share (these rows carry no `turnId`: a
 * conversation held in somebody else's store has no Fire turn identity, which
 * is exactly why the full-read path above leaves them to canon verbatim).
 *
 * Three rules, and the middle one is the whole point of bounding:
 *
 *  · a page row whose id is cached CORRECTS that row in place — keeping the
 *    row's position and the fields only the cache can know (artifacts);
 *  · a cached row the page does not name STANDS. The page never claimed to
 *    represent it, so its silence is not a deletion verdict — the failure this
 *    generalization exists to prevent, since a 400-row page of a 4,000-row
 *    session would otherwise erase nine tenths of it on every reload;
 *  · an unseen page row is INSERTED on the side the coverage says it came
 *    from: at the head when material precedes this page (loading earlier), at
 *    the tail otherwise (new work).
 */
function reconcileBoundedPage(
  cached: Turn[],
  page: Turn[],
  coverage: TranscriptCoverage,
): Turn[] {
  if (page.length === 0) return cached;
  if (cached.length === 0) return page;

  const pageById = new Map<string, Turn>();
  for (const row of page) pageById.set(row.id, row);

  const seen = new Set<string>();
  const merged = cached.map((row) => {
    const correction = pageById.get(row.id);
    if (!correction) return row;
    seen.add(row.id);
    return {
      ...row,
      ...correction,
      // An in-place correction keeps the row's identity ON THIS SURFACE — the
      // same law `applyDurableWindow` and the full read already hold.
      id: row.id,
      artifacts: correction.artifacts ?? row.artifacts,
    };
  });

  const unseen = page.filter((row) => !seen.has(row.id));
  if (unseen.length === 0) return merged;
  // An older page's rows precede everything already held; a newer page's
  // follow. The engine said which this is; nothing here guesses from content
  // or from timestamps a provider may not have stamped.
  return coverage.itemsAfter > 0 ? [...unseen, ...merged] : [...merged, ...unseen];
}

/**
 * Reconcile a completed cached projection with the current canonical projection.
 *
 * When the canonical read carries durable identities on any rows (One History
 * Authority H2 stamps new prose while historical rows remain legacy), canonical
 * history IS the structure: it may correct, shorten, or extend the cached
 * materialization. Cached rows contribute only fields canon cannot know
 * (artifacts), joined for identity-carrying rows by identity — never by content.
 * Identity-less canonical rows remain exactly as the authority returned them;
 * no identity or positional relationship is reconstructed for the legacy prefix.
 *
 * A canonical read WITHOUT identities (legacy sessions, notice-bearing
 * recoveries) keeps the original extension-only contract: canonical data must
 * prove it extends the cached prefix; shorter or unrelated responses cannot
 * delete a view the browser already knows was complete.
 *
 * `coverage` GENERALIZES this one owner from "an authoritative FULL read" to
 * "an authoritative full read **or** an authoritative bounded window"
 * (2026-08-29). A provider-native transcript is read a page at a time — the
 * engine projects every record a runtime holds, and one real session runs to
 * thousands of rows — so a read may now be authoritative over a RANGE rather
 * than over the whole conversation. Absent means what it always meant: this
 * canonical read speaks for the entire session, and every rule above applies
 * unchanged. Present means it speaks only for the rows it names, which is a
 * strictly weaker claim and must not be allowed to delete anything outside it.
 *
 * This is deliberately not a second reconciliation function. A bounded page
 * arrives through the same reload owner, merges into the same transcript state,
 * and lands in the same cache; the only thing that varies is how far the
 * incoming read is entitled to speak.
 */
export function reconcileTranscript(
  cached: Turn[],
  canonical: Turn[],
  coverage?: TranscriptCoverage | null,
): Turn[] {
  if (coverage) return reconcileBoundedPage(cached, canonical, coverage);
  if (cached.length === 0) return canonical;

  if (canonical.some((turn) => turn.turnId)) {
    const cachedByTurnId = new Map<string, Turn[]>();
    for (const item of cached) {
      if (!item.turnId) continue;
      const matches = cachedByTurnId.get(item.turnId) ?? [];
      matches.push(item);
      cachedByTurnId.set(item.turnId, matches);
    }
    // The full read is the WHOLE turn. For a row it states complete, whole
    // coverage is a claim it can truthfully make — and the only lawful defense
    // against a later stale fragment: an unknown-coverage row is corrected
    // WHOLESALE by the next window (one trailing envelope replaced a whole
    // completed reply with its own last words), while a `whole` row's words no
    // window may change. An incomplete row's coverage stays honestly unknown —
    // the read cannot claim wholeness for a turn still moving — and operator
    // rows carry no coverage claim at all (their words are stated once, never
    // folded from fragments).
    const accounted = (row: Turn): Turn =>
      row.speaker === 'operator' || row.complete !== true
        ? row
        : { ...row, durableAccount: WHOLE_TURN };
    const restated = new Set<string>();
    // AN OCCURRENCE IS ITS OWN ROW, AND HAS ITS OWN IDENTITY.
    //
    // A turn used to produce at most one row per lane, so `turnId + speaker`
    // was unique and a canonical row could inherit its cached counterpart's
    // `id` to keep its place on the surface. Serving every committed
    // occurrence ended that: one turn now yields its reply AND each piece of
    // work the runtime did, all under the same turn and the same endpoint.
    //
    // Under the old key every occurrence matched the FIRST cached row of its
    // turn. Executed on the real projector: three rows arrived at the pane
    // carrying one id between them, and — worse than the duplicate key — the
    // reply inherited an occurrence's `activity` through the field merge, so
    // rows wore each other's records.
    //
    // An occurrence does not need the turn-and-lane fallback, because it has
    // something a prose row does not: the identity of the thing that happened.
    // `occurrenceKey` states that rule once, for this owner and for the durable
    // window merge, which had the identical key and the identical defect.
    const joinKey = (row: Turn): string | null => {
      if (!row.turnId) return null;
      const occurrence = occurrenceKey(row);
      return occurrence
        ? `${row.turnId}\u0000occurrence\u0000${occurrence}`
        : `${row.turnId}\u0000${speakerKey(row)}`;
    };
    const reconciled = canonical.map((item) => {
      // A legacy row carries no join key. Canon owns it verbatim; assigning a
      // cached row by content or position would manufacture the identity H2
      // deliberately did not backfill.
      if (!item.turnId) return item;
      // One key, both kinds: an occurrence joins the same occurrence, and a
      // prose row joins its own lane's prose — never the other way round, so
      // no row can inherit a different row's fields.
      const itemKey = joinKey(item);
      const matches = cachedByTurnId.get(item.turnId) ?? [];
      const cachedMatch = matches.find((candidate) => joinKey(candidate) === itemKey);
      if (!cachedMatch || itemKey === null) return accounted(item);
      restated.add(itemKey);
      // The stale RANGE may not survive the merge (a kept `window` claim would
      // let a later fragment "extend" words it never folded), and the cached
      // account never speaks for canon's words — `accounted` states the only
      // claim this read can make.
      const { durableAccount, ...cachedFields } = cachedMatch;
      void durableAccount;
      return accounted({
        ...cachedFields,
        ...item,
        // An in-place correction keeps the row's identity ON THIS SURFACE
        // (the same law `applyDurableWindow` already holds): swapping `id`
        // re-keys the rendered row, which unmounts it and resets its
        // row-local UI state for no new fact.
        id: cachedMatch.id,
        artifacts: item.artifacts ?? cachedMatch.artifacts,
      });
    });
    // ── what the display-safe read structurally CANNOT restate ──────────────
    // A pure tool turn has no prose bubble, so the canonical read omits the
    // row entirely — and its artifacts are policy-classified, which this
    // reader is not allowed to witness. Absence of a fact the reader cannot
    // see is not a deletion verdict: an identity-carrying, artifact-bearing
    // cached row canon did not restate stands, in its cached neighborhood
    // (after the restated row it followed, or at the head). Rows without
    // artifacts stay canon's to drop — canon owns the structure.
    const orphans: { row: Turn; afterKey: string | null }[] = [];
    let lastRestated: string | null = null;
    for (const row of cached) {
      const key = joinKey(row);
      if (key && restated.has(key)) {
        lastRestated = key;
        continue;
      }
      if (key && (row.artifacts?.length ?? 0) > 0) {
        orphans.push({ row, afterKey: lastRestated });
      }
    }
    if (orphans.length === 0) return reconciled;
    const byAfter = new Map<string | null, Turn[]>();
    for (const orphan of orphans) {
      const group = byAfter.get(orphan.afterKey) ?? [];
      group.push(orphan.row);
      byAfter.set(orphan.afterKey, group);
    }
    const out: Turn[] = [...(byAfter.get(null) ?? [])];
    for (const item of reconciled) {
      out.push(item);
      const key = joinKey(item);
      if (key) out.push(...(byAfter.get(key) ?? []));
    }
    return out;
  }

  if (canonical.length === 0 || canonical.length < cached.length) return cached;

  for (let index = 0; index < cached.length; index += 1) {
    if (transcriptFingerprint(cached[index]) !== transcriptFingerprint(canonical[index])) {
      return cached;
    }
  }

  const cachedByFingerprint = new Map<string, Turn[]>();
  for (const item of cached) {
    const key = transcriptFingerprint(item);
    const matches = cachedByFingerprint.get(key) ?? [];
    matches.push(item);
    cachedByFingerprint.set(key, matches);
  }

  return canonical.map((item) => {
    const matches = cachedByFingerprint.get(transcriptFingerprint(item));
    const cachedMatch = matches?.shift();
    if (!cachedMatch) return item;
    return {
      ...cachedMatch,
      ...item,
      artifacts: item.artifacts ?? cachedMatch.artifacts,
    };
  });
}

/**
 * Persist the prefix proven complete by a finished assistant turn, PLUS trailing
 * material already proven durable by canonical turn identity. An admitted
 * operator prompt and a display-safe assistant segment are both durable history
 * once they carry `turnId`, even when the segment rail honestly cannot state a
 * completion fact. Reload must repaint them. Only local optimism and
 * identity-less unfinished assistant rows are excluded.
 *
 * Local optimism has two spellings and BOTH are excluded, including from the
 * proven prefix: `pending` (dispatched, not yet answered) and `unconfirmed` (an
 * admission this door never witnessed). The second one is why the prefix is
 * filtered at all — an unwitnessed row sits in the transcript until the person
 * resolves it, so a later turn completing would otherwise promote this door's
 * unwitnessed claim into cached history, and a reload would repaint it beside
 * whatever the canonical read says actually happened. It is one surface's
 * optimism; it survives nothing.
 */
export function cacheableCompletedTranscript(transcript: Turn[]): Turn[] {
  const durable = transcript.filter(
    (item) => item.pending !== true && item.state !== 'unconfirmed',
  );
  let completedThrough = -1;
  for (let index = 0; index < durable.length; index += 1) {
    const item = durable[index];
    if (item.speaker !== 'operator' && item.complete === true) completedThrough = index;
  }
  const prefix = completedThrough < 0 ? [] : durable.slice(0, completedThrough + 1);
  const trailing = durable
    .slice(completedThrough + 1)
    .filter((item) => item.speaker === 'operator' || Boolean(item.turnId));
  return [...prefix, ...trailing];
}

export function compactFireWorkspaceSnapshot(
  snapshot: FireWorkspaceSnapshot,
  transcriptLimit = DEFAULT_TRANSCRIPT_CACHE_LIMIT,
): FireWorkspaceSnapshot {
  const allActiveScopes = new Set(
    Object.entries(snapshot.activeSessionByEndpoint).map(([endpoint, sessionId]) =>
      sessionScopeKey(endpoint, sessionId),
    ),
  );
  const activeTranscripts = new Set(
    [...allActiveScopes].filter((scope) => scope in snapshot.transcripts),
  );
  const rankedInactive = Object.keys(snapshot.transcripts)
    .filter((sessionId) => !activeTranscripts.has(sessionId))
    .sort(
      (left, right) =>
        (snapshot.transcriptTouchedAt[right] ?? 0) -
        (snapshot.transcriptTouchedAt[left] ?? 0),
    );
  const keep = new Set(activeTranscripts);
  const remaining = Math.max(0, transcriptLimit - keep.size);
  for (const sessionId of rankedInactive.slice(0, remaining)) keep.add(sessionId);

  const transcripts = Object.fromEntries(
    Object.entries(snapshot.transcripts).filter(([sessionId]) => keep.has(sessionId)),
  );
  const draftsBySession = Object.fromEntries(
    Object.entries(snapshot.draftsBySession).filter(
      ([scope]) => keep.has(scope) || allActiveScopes.has(scope),
    ),
  );
  const transcriptTouchedAt = Object.fromEntries(
    Object.entries(snapshot.transcriptTouchedAt).filter(([sessionId]) => keep.has(sessionId)),
  );
  const sessionsByEndpoint = Object.fromEntries(
    Object.entries(snapshot.sessionsByEndpoint).map(([endpoint, sessions]) => [
      endpoint,
      sessions.slice(0, DEFAULT_SESSION_SUMMARY_LIMIT_PER_ENDPOINT),
    ]),
  );
  const retainedScopes = new Set([
    ...keep,
    ...allActiveScopes,
    ...Object.keys(draftsBySession),
    ...Object.keys(snapshot.agentCreationBySession ?? {}),
    ...Object.entries(sessionsByEndpoint).flatMap(([endpoint, sessions]) =>
      sessions.map((session) => sessionScopeKey(endpoint, session.id)),
    ),
  ]);
  const sessionEndpointByScope = Object.fromEntries(
    Object.entries(snapshot.sessionEndpointByScope).filter(([scope]) =>
      retainedScopes.has(scope),
    ),
  );

  return {
    ...snapshot,
    schemaVersion: FIRE_WORKSPACE_CACHE_SCHEMA_VERSION,
    transcripts,
    draftsBySession,
    sessionEndpointByScope,
    transcriptTouchedAt,
    sessionsByEndpoint,
    ...(snapshot.sessionDurableCursorByScope
      ? {
        sessionDurableCursorByScope: Object.fromEntries(
          Object.entries(snapshot.sessionDurableCursorByScope).filter(([scope]) =>
            retainedScopes.has(scope),
          ),
        ),
      }
      : {}),
  };
}

function openWorkspaceDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(FIRE_WORKSPACE_DB_NAME, FIRE_WORKSPACE_DB_VERSION);
    let blocked = false;
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(FIRE_WORKSPACE_STORE)) {
        database.createObjectStore(FIRE_WORKSPACE_STORE, { keyPath: 'namespace' });
      }
    };
    request.onblocked = () => {
      blocked = true;
      reject(new Error('Fire workspace cache upgrade was blocked by an older client.'));
    };
    request.onsuccess = () => {
      const database = request.result;
      if (blocked) {
        database.close();
        return;
      }
      database.onversionchange = () => database.close();
      resolve(database);
    };
    request.onerror = () => reject(request.error ?? new Error('Could not open Fire workspace cache.'));
  });
}

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Fire workspace cache request failed.'));
  });
}

function transactionDone(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () =>
      reject(transaction.error ?? new Error('Fire workspace cache transaction aborted.'));
    transaction.onerror = () =>
      reject(transaction.error ?? new Error('Fire workspace cache transaction failed.'));
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function isStringRecord(value: unknown): value is Record<string, string> {
  return isRecord(value) && Object.values(value).every((item) => typeof item === 'string');
}

function isComposerContent(value: unknown): value is FireComposerContent {
  return isRecord(value) &&
    typeof value.value === 'string' &&
    Array.isArray(value.attachments) &&
    value.attachments.every((attachment) =>
      isRecord(attachment) &&
      typeof attachment.path === 'string' &&
      typeof attachment.name === 'string'
    );
}

function isComposerDraft(value: unknown): boolean {
  return isComposerContent(value) &&
    (!('pendingSubmission' in value) ||
      value.pendingSubmission === undefined ||
      isComposerContent(value.pendingSubmission)) &&
    // A string is the shape this field held before a delivery could carry
    // attachments. Accepted so an existing snapshot still restores its
    // interrupted words rather than being discarded whole.
    (!('pendingSteer' in value) ||
      value.pendingSteer === undefined ||
      typeof value.pendingSteer === 'string' ||
      isComposerContent(value.pendingSteer)) &&
    (!('pendingOutcome' in value) ||
      value.pendingOutcome === undefined ||
      value.pendingOutcome === 'unknown') &&
    (!('resend' in value) ||
      value.resend === undefined ||
      (isRecord(value.resend) &&
        typeof value.resend.correlationKey === 'string' &&
        isComposerContent(value.resend.content)));
}

function isNativeSessionState(value: unknown): boolean {
  if (!isRecord(value)) return false;
  const optionalText = (field: unknown) =>
    field === undefined || field === null || typeof field === 'string';
  return (value.liveness === 'live' || value.liveness === 'ended' || value.liveness === 'unknown') &&
    typeof value.lifecycle === 'string' &&
    typeof value.observed_at === 'string' &&
    optionalText(value.parent_native_session_id) &&
    optionalText(value.native_lifecycle) &&
    optionalText(value.native_entrypoint) &&
    optionalText(value.runtime_version);
}

function isSessionSummary(value: unknown): boolean {
  return isRecord(value) &&
    typeof value.id === 'string' &&
    // Absent on a runtime-door row (see `FireSessionSummary.agent`); a string
    // when the canonical reader named them. Neither shape is a corrupt row.
    (value.agent === undefined || typeof value.agent === 'string') &&
    (value.provider === undefined || typeof value.provider === 'string') &&
    (value.title === null || typeof value.title === 'string') &&
    (value.preview === undefined || value.preview === null || typeof value.preview === 'string') &&
    (value.started_at === null || typeof value.started_at === 'string' || typeof value.started_at === 'number') &&
    (value.updated_at === null || typeof value.updated_at === 'string' || typeof value.updated_at === 'number') &&
    (value.turn_count === null || typeof value.turn_count === 'number') &&
    // Optional at BOTH altitudes: a canonical Agent conversation has no
    // provider thread, and a record written by a bundle that predates the field
    // carries none. Neither is a corrupt row, so neither may condemn the
    // workspace record it is in.
    (value.native_session_id === undefined ||
      value.native_session_id === null ||
      typeof value.native_session_id === 'string') &&
    (value.origin === undefined || value.origin === null || typeof value.origin === 'string') &&
    (value.native_state === undefined ||
      value.native_state === null ||
      isNativeSessionState(value.native_state));
}

function isTurn(value: unknown): boolean {
  return isRecord(value) &&
    typeof value.id === 'string' &&
    (value.speaker === 'operator' ||
      (isRecord(value.speaker) && typeof value.speaker.endpoint === 'string')) &&
    typeof value.content === 'string' &&
    typeof value.createdAt === 'string' &&
    // `source` is optional in the domain (`Turn.source?`): a durable notice
    // row and a native runtime-door row honestly carry none, and one such row
    // must not condemn the whole workspace record.
    (value.source === undefined || value.source === 'text' || value.source === 'voice') &&
    (value.complete === undefined || typeof value.complete === 'boolean') &&
    (value.artifacts === undefined || Array.isArray(value.artifacts)) &&
    (value.turnId === undefined || typeof value.turnId === 'string') &&
    (value.eventId === undefined || typeof value.eventId === 'string');
}

function isFireWorkspaceSnapshotPayload(value: unknown): value is Record<string, unknown> {
  if (!isRecord(value)) return false;
  return (
    typeof value.selectedEndpoint === 'string' &&
    typeof value.updatedAt === 'number' && Number.isFinite(value.updatedAt) &&
    isStringRecord(value.activeSessionByEndpoint) &&
    isRecord(value.sessionsByEndpoint) &&
    Object.values(value.sessionsByEndpoint).every(
      (sessions) => Array.isArray(sessions) && sessions.every(isSessionSummary),
    ) &&
    isRecord(value.sessionCursorByEndpoint) &&
    Object.values(value.sessionCursorByEndpoint).every(
      (cursor) => cursor === null || typeof cursor === 'string',
    ) &&
    isRecord(value.transcripts) &&
    Object.values(value.transcripts).every(
      (transcript) => Array.isArray(transcript) && transcript.every(isTurn),
    ) &&
    (value.agentCreationBySession === undefined ||
      (isRecord(value.agentCreationBySession) && Object.values(value.agentCreationBySession).every(isAgentCreationDraft))) &&
    isRecord(value.draftsBySession) &&
    Object.values(value.draftsBySession).every(isComposerDraft) &&
    isRecord(value.transcriptTouchedAt) &&
    Object.values(value.transcriptTouchedAt).every(
      (timestamp) => typeof timestamp === 'number' && Number.isFinite(timestamp),
    ) &&
    (value.sessionDurableCursorByScope === undefined ||
      (isRecord(value.sessionDurableCursorByScope) &&
        Object.values(value.sessionDurableCursorByScope).every(
          (sequence) => typeof sequence === 'number' && Number.isFinite(sequence) && sequence >= 1,
        )))
  );
}

function isLegacyFireWorkspaceSnapshotPayload(value: unknown): value is Record<string, unknown> {
  return isFireWorkspaceSnapshotPayload(value) && isStringRecord(value.sessionEndpointById);
}

function isScopedFireWorkspaceSnapshotPayload(value: unknown): value is Record<string, unknown> {
  if (!isFireWorkspaceSnapshotPayload(value)) return false;
  const ownership = value.sessionEndpointByScope;
  return isStringRecord(ownership) && Object.entries(ownership).every(([scope, endpoint]) =>
    sessionScopeFromKey(scope)?.endpoint === endpoint,
  );
}

function addLegacyOwnership(
  candidates: Map<string, Set<AgentEndpoint>>,
  sessionId: string,
  endpoint: AgentEndpoint,
): void {
  const owners = candidates.get(sessionId) ?? new Set<AgentEndpoint>();
  owners.add(endpoint);
  candidates.set(sessionId, owners);
}

function legacyOwnership(value: Record<string, unknown>): {
  candidates: Map<string, Set<AgentEndpoint>>;
  sessionEndpointByScope: Record<string, AgentEndpoint>;
} {
  const candidates = new Map<string, Set<AgentEndpoint>>();
  const active = value.activeSessionByEndpoint as Record<string, string>;
  for (const [endpoint, sessionId] of Object.entries(active)) {
    addLegacyOwnership(candidates, sessionId, endpoint);
  }
  const summaries = value.sessionsByEndpoint as Record<string, FireSessionSummary[]>;
  for (const [endpoint, sessions] of Object.entries(summaries)) {
    for (const session of sessions) addLegacyOwnership(candidates, session.id, endpoint);
  }
  const explicit = value.sessionEndpointById as Record<string, AgentEndpoint>;
  for (const [sessionId, endpoint] of Object.entries(explicit)) {
    addLegacyOwnership(candidates, sessionId, endpoint);
  }

  const sessionEndpointByScope: Record<string, AgentEndpoint> = {};
  for (const [sessionId, owners] of candidates) {
    for (const endpoint of owners) {
      sessionEndpointByScope[sessionScopeKey(endpoint, sessionId)] = endpoint;
    }
  }
  return { candidates, sessionEndpointByScope };
}

function migrateLegacySessionSlots<T>(
  source: Record<string, T>,
  candidates: ReadonlyMap<string, ReadonlySet<AgentEndpoint>>,
): Record<string, T> {
  const scoped: Record<string, T> = {};
  for (const [sessionId, value] of Object.entries(source)) {
    const owners = candidates.get(sessionId);
    // Legacy cache entries contain only a bare id. If more than one endpoint
    // claims it, retaining either payload would disclose/overwrite history.
    if (!owners || owners.size !== 1) continue;
    const endpoint = owners.values().next().value as AgentEndpoint;
    scoped[sessionScopeKey(endpoint, sessionId)] = value;
  }
  return scoped;
}

/** Validate deployed discriminators and normalize every readable record to v3. */
export function migrateFireWorkspaceSnapshot(value: unknown): FireWorkspaceSnapshot | null {
  if (!isRecord(value)) return null;
  if (value.schemaVersion === FIRE_WORKSPACE_CACHE_SCHEMA_VERSION) {
    if (!isScopedFireWorkspaceSnapshotPayload(value)) return null;
    return value as FireWorkspaceSnapshot;
  }
  if (value.schemaVersion !== 1 && value.schemaVersion !== 2) return null;
  if (!isLegacyFireWorkspaceSnapshotPayload(value)) return null;
  const { candidates, sessionEndpointByScope } = legacyOwnership(value);
  return {
    selectedEndpoint: value.selectedEndpoint as AgentEndpoint,
    activeSessionByEndpoint: value.activeSessionByEndpoint as Record<AgentEndpoint, string>,
    sessionsByEndpoint: value.sessionsByEndpoint as Record<AgentEndpoint, FireSessionSummary[]>,
    sessionCursorByEndpoint: value.sessionCursorByEndpoint as Record<AgentEndpoint, string | null>,
    transcripts: migrateLegacySessionSlots(value.transcripts as Record<string, Turn[]>, candidates),
    draftsBySession: migrateLegacySessionSlots(
      value.draftsBySession as Record<string, FireComposerDraft>,
      candidates,
    ),
    sessionEndpointByScope,
    transcriptTouchedAt: migrateLegacySessionSlots(
      value.transcriptTouchedAt as Record<string, number>,
      candidates,
    ),
    updatedAt: value.updatedAt as number,
    schemaVersion: FIRE_WORKSPACE_CACHE_SCHEMA_VERSION,
  };
}

export async function loadFireWorkspace(
  namespace: string,
): Promise<FireWorkspaceSnapshot | null> {
  await workspaceSaveQueue.wait(namespace);
  if (typeof indexedDB === 'undefined') return null;
  const database = await openWorkspaceDatabase();
  try {
    const transaction = database.transaction(FIRE_WORKSPACE_STORE, 'readonly');
    const completed = transactionDone(transaction);
    const stored = await requestResult(
      transaction.objectStore(FIRE_WORKSPACE_STORE).get(namespace),
    ) as StoredWorkspace | undefined;
    await completed;
    return migrateFireWorkspaceSnapshot(stored?.snapshot);
  } finally {
    database.close();
  }
}

async function writeFireWorkspace(
  namespace: string,
  snapshot: FireWorkspaceSnapshot,
): Promise<void> {
  if (typeof indexedDB === 'undefined') return;
  const database = await openWorkspaceDatabase();
  try {
    const migrated = migrateFireWorkspaceSnapshot(snapshot);
    if (!migrated) return;
    const compacted = compactFireWorkspaceSnapshot(migrated);
    const transaction = database.transaction(FIRE_WORKSPACE_STORE, 'readwrite');
    const committed = transactionDone(transaction);
    const store = transaction.objectStore(FIRE_WORKSPACE_STORE);
    const current = await requestResult(store.get(namespace)) as StoredWorkspace | undefined;
    const migratedCurrent = migrateFireWorkspaceSnapshot(current?.snapshot);
    if (!migratedCurrent || migratedCurrent.updatedAt <= compacted.updatedAt) {
      await requestResult(store.put({ namespace, snapshot: compacted }));
    }
    await committed;
  } finally {
    database.close();
  }
}

export async function saveFireWorkspace(
  namespace: string,
  snapshot: FireWorkspaceSnapshot,
): Promise<void> {
  await workspaceSaveQueue.enqueue(namespace, snapshot);
}

const workspaceSaveQueue = createNamespaceSaveQueue(writeFireWorkspace);
