// conversationProjection.ts
// THE one conversation projection (return-circuit A2).
//
// Many roads carry one fact. Only this decides what an ordered canonical fact
// MEANS to the conversation.
//
// Road 1 (Conversation) creates the fact. Road 2 (direct stream, Fire Delivery,
// durable history) carries it — independently, asynchronously, and at different
// speeds. This module is Road 3: it takes whichever copy arrived FIRST and folds
// it into the conversation's readable account. Road 4 (speech transport and
// playback) and Road 5 (React) sit downstream of the settled result.
//
// What that costs a caller, and what it buys:
//
//   · **First arrival paints.** `projectConversationEvent` never waits for another
//     carrier, for a terminal, for a contiguous prefix, or for a cloud round trip.
//     A door may apply the direct stream's copy, Delivery's copy, or a history
//     page's copy — whichever it holds — and the conversation is correct after
//     each one.
//   · **Later copies are silent or enriching, never a second event.** Occurrence
//     identity is `eventId`; durable per-session `sequence` is order; `turnId`
//     joins one turn. A copy carrying nothing new returns the IDENTICAL
//     projection object, so `next === previous` is a sound "did anything happen?"
//     test and a React consumer commits nothing. A copy carrying MORE (the rail
//     dropped a segment's text past its character bound; the history page has it)
//     fills the missing fields in place. A copy carrying LESS can never erase
//     what a richer copy already established.
//   · **A hole labels coverage; it does not author meaning.** A missing span is
//     stated in {@link ProjectionCoverage.holes} so the door can ask its own
//     recovery road for a repair. It does not block the newer facts already safe
//     to show, does not reset the conversation, and cannot make a turn look
//     failed, interrupted, completed, or empty.
//   · **Nothing is invented and nothing disappears.** A carrier that brings an
//     occurrence without its payload still records the occurrence, and every
//     canonical fact this projection holds but the door does not yet render is
//     named in {@link ProjectionCoverage.owed}. Coverage debt is stated; it is
//     never disappearance dressed as success.
//
// PURE, and deliberately so: no fetch, no socket, no timer, no React state, no
// module-level mutable map, no clock. Every input is an argument and every output
// is a new value. That is what lets one authored interpretation execute locally
// and independently inside every door instead of becoming a ninth deployable
// component.
//
// It is also NOT: a store, a ledger, a transport, a fetcher, a coordinator, or a
// lifecycle authority. It never learns a socket's state and never asks anyone for
// anything.

/** Which road carried a copy. Recorded as evidence; never an input to meaning. */
export type ConversationCarrier = "delivery" | "history" | "direct" | "unknown";

/**
 * The one lane a canonical event kind belongs to.
 *
 * Every kind in the generated durable vocabulary maps here exactly once —
 * `check-conversation-projection-parity.ts` refuses a build where one does not,
 * so a kind added to the contract cannot quietly become invisible.
 *
 * `unknown` is for a kind this build's vocabulary does not name. It is a NAMED
 * state: the occurrence is still recorded and still counted as coverage debt.
 * Guessing a lane from a kind's spelling would be this projection inventing a
 * fact, which is the one thing it may never do.
 */
export type ConversationLane =
  | "operator"
  | "assistant"
  | "reasoning"
  | "terminal"
  | "tool"
  | "artifact"
  | "speech"
  | "run"
  | "interaction"
  | "lifecycle"
  | "council"
  | "runtime"
  | "unknown";

/**
 * Kind → lane. The whole vocabulary, in the generated contract's own order.
 *
 * Read from here; never restate a mapping at a call site. Two places deciding
 * what `turn.failed` means to a conversation is exactly the duplication this
 * module exists to end.
 */
export const CONVERSATION_LANE_BY_EVENT_KIND: Readonly<Record<string, ConversationLane>> = {
  "session.opened": "lifecycle",
  "provider.bound": "lifecycle",
  "provider.rebound": "lifecycle",
  "inference.route_observed": "lifecycle",
  "session.title_changed": "lifecycle",
  "session.archived": "lifecycle",
  "session.closed": "lifecycle",
  "turn.admitted": "lifecycle",
  "operator.message": "operator",
  "turn.started": "lifecycle",
  "assistant.segment": "assistant",
  "assistant.reasoning_segment": "reasoning",
  "progress.reported": "lifecycle",
  "notice.reported": "lifecycle",
  "plan.updated": "lifecycle",
  "usage.reported": "lifecycle",
  "turn.completed": "terminal",
  "turn.interrupted": "terminal",
  "turn.failed": "terminal",
  "tool.requested": "tool",
  "tool.started": "tool",
  "tool.progressed": "tool",
  "tool.completed": "tool",
  "tool.failed": "tool",
  "consent.requested": "interaction",
  "consent.resolved": "interaction",
  "clarification.requested": "interaction",
  "clarification.resolved": "interaction",
  "delegation.requested": "run",
  "delegation.accepted": "run",
  "run.started": "run",
  "run.progressed": "run",
  "run.completed": "run",
  "run.failed": "run",
  "run.cancelled": "run",
  "artifact.declared": "artifact",
  "artifact.created": "artifact",
  "artifact.updated": "artifact",
  "artifact.redacted": "artifact",
  "terminal.output_segment": "artifact",
  "diff.created": "artifact",
  "card.presented": "artifact",
  "audio.segment_available": "speech",
  "council.opened": "council",
  "council.order_set": "council",
  "council.speaker_state_changed": "council",
  "council.agent_passed": "council",
  "council.completed": "council",
  "identity.snapshot_presented": "lifecycle",
  "runtime.unmapped_event": "runtime",
  "runtime.malformed_event": "runtime",
  "runtime.error": "runtime",
};

/** The lane one canonical kind belongs to, or `unknown` when this build has no mapping. */
export function laneOfEventKind(kind: string): ConversationLane {
  return Object.prototype.hasOwnProperty.call(CONVERSATION_LANE_BY_EVENT_KIND, kind)
    ? CONVERSATION_LANE_BY_EVENT_KIND[kind]
    : "unknown";
}

/** Runtime observations belong to activity; media bytes stay on the speech/artifact roads. */
export function isActivityEvent(kind: string): boolean {
  const lane = laneOfEventKind(kind);
  return lane === "reasoning" || lane === "tool" || lane === "run" || lane === "runtime"
    || (lane === "lifecycle" && kind !== "turn.admitted" && kind !== "provider.bound" && kind !== "provider.rebound");
}

/**
 * The bounded lifecycle scalars a carrier is allowed to restate from a committed
 * payload — the delivery contract's closed key space
 * (`DELIVERY_PROJECTION_LIFECYCLE_KEYS`), and nothing wider.
 *
 * These are the only shape in which a payload-free road can carry terminal,
 * tool, or progress DETAIL. Absent means the carrier did not carry it, never
 * that the fact does not exist.
 */
export interface ConversationLifecycleScalars {
  readonly phase?: string;
  readonly reason?: string;
  readonly state?: string;
  readonly status?: string;
  readonly terminal?: string;
}

const LIFECYCLE_KEYS = ["phase", "reason", "state", "status", "terminal"] as const;
const RECEIPT_KEYS = ["label", "status", "callId"] as const;

/**
 * A bounded activity receipt, where a carrier carried one — the display-safe
 * NAME of what ran and how it ended. Never arguments, never output, never a path.
 */
export interface ConversationActivityReceipt {
  readonly label?: string;
  readonly status?: string;
  readonly callId?: string;
}

/**
 * One canonical occurrence as a carrier narrowed it. The ONE input shape.
 *
 * A carrier translates its own wire into this and stops there; it does not
 * decide what the occurrence means. `text`, `lifecycle` and `activity` are
 * optional because a road may legitimately carry the occurrence without them —
 * absent is "this copy did not carry it", never "this fact has none".
 */
export interface ProjectedInput {
  readonly correlationKey?: string;
  readonly encoding?: string;
  readonly attachments?: readonly unknown[];
}

export interface CanonicalConversationEvent {
  readonly observation?: Readonly<Record<string, unknown>>;
  readonly input?: ProjectedInput;
  readonly eventId: string;
  readonly sessionId: string;
  readonly sequence: number;
  readonly kind: string;
  readonly committedAt: string;
  readonly turnId?: string;
  readonly agentId?: string;
  readonly text?: string;
  readonly lifecycle?: ConversationLifecycleScalars;
  readonly activity?: ConversationActivityReceipt;
  readonly carrier?: ConversationCarrier;
}

/** One retained prose occurrence, at the durable position that committed it. */
export interface ProjectedSegment {
  readonly input?: ProjectedInput;
  readonly sequence: number;
  readonly eventId: string;
  readonly lane: "operator" | "assistant";
  readonly text: string;
  /** False when no carrier has yet carried this occurrence's words. */
  readonly textCarried: boolean;
  readonly committedAt: string;
  readonly turnId?: string;
  readonly agentId?: string;
  readonly firstCarrier: ConversationCarrier;
}

/** One retained non-prose occurrence: the fact, its lane, and what was carried. */
export interface ProjectedMark {
  readonly observation?: Readonly<Record<string, unknown>>;
  readonly sequence: number;
  readonly eventId: string;
  readonly kind: string;
  readonly lane: ConversationLane;
  readonly committedAt: string;
  readonly turnId?: string;
  readonly lifecycle?: ConversationLifecycleScalars;
  readonly activity?: ConversationActivityReceipt;
  readonly firstCarrier: ConversationCarrier;
}

/** One durable position's contribution to a row's words. */
export interface ProjectedPart {
  readonly sequence: number;
  readonly text: string;
}

/**
 * One lane of one turn, and the exact durable span its words account for.
 *
 * `from`/`through` is the closed range of positions these words are the fold of
 * — the fact a merge reasons with instead of comparing text. `committedAt` is
 * the time of the row's EARLIEST position, so it does not drift as the row grows.
 */
export interface ProjectedRow {
  readonly input?: ProjectedInput;
  readonly eventId: string;
  readonly text: string;
  readonly parts: readonly ProjectedPart[];
  readonly from: number;
  readonly through: number;
  readonly committedAt: string;
}

/** The one terminal a turn may have. Authored by the canonical terminal event alone. */
export interface ProjectedTerminal {
  readonly eventId: string;
  readonly sequence: number;
  readonly kind: string;
  /** From the canonical kind — never from a socket, a timeout, or a topic loss. */
  readonly outcome: "completed" | "interrupted" | "failed";
  readonly committedAt: string;
  /** The carrier's bounded restatement, where it carried one. */
  readonly detail?: ConversationLifecycleScalars;
}

/** One tool or artifact occurrence, kept as the bounded fact it is. */
export interface ProjectedActivity {
  readonly observation?: Readonly<Record<string, unknown>>;
  readonly eventId: string;
  readonly sequence: number;
  readonly kind: string;
  readonly committedAt: string;
  readonly receipt?: ConversationActivityReceipt;
}

/**
 * One durable speech obligation: it EXISTS and it is owed. Bytes are somebody
 * else's job (Road 4) and never travel through here.
 */
export interface ProjectedSpeech {
  readonly speechId: string;
  readonly sequence: number;
  readonly committedAt: string;
}

/** One turn, joined by `turnId` and ordered by the durable position it first spoke at. */
export interface ProjectedTurn {
  readonly turnId: string;
  /** Lowest durable position of ANY occurrence naming this turn. */
  readonly firstSequence: number;
  /** Lowest durable position of a PROSE occurrence; 0 when none has arrived. */
  readonly firstProseSequence: number;
  /** Highest durable position of a PROSE occurrence; 0 when none has arrived. */
  readonly lastProseSequence: number;
  readonly operator: ProjectedRow | null;
  readonly assistant: ProjectedRow | null;
  /**
   * FURTHER things the person said INTO this turn while it was running, each
   * its own message, in committed order.
   *
   * A turn used to hold exactly one operator row, because a turn used to be one
   * prompt. Steering ended that: a person can now send into a turn that is
   * already working, and each of those is a separate thing they said at a
   * separate moment. Folding them onto `operator` — which is what the row's
   * part-joining did, since it was built for ONE message arriving across a
   * durable window — glued them into a sentence nobody sent:
   * `"Count from 1 to 40.Stop counting; reply STEERED."`
   *
   * `operator` stays the turn's OPENING prompt, so every existing reader is
   * unchanged. These are additional, and a road that does not know about them
   * renders exactly what it rendered before.
   */
  readonly deliveries: readonly ProjectedRow[];
  /**
   * The committed time of the highest-sequence PROSE occurrence retained for this
   * turn, whether or not its words were carried. One rule for every road: the
   * live rail used to skip a text-free segment here while a history page counted
   * it, so the same turn could carry two different times depending on which road
   * a door happened to be on.
   *
   * Eviction does not revise it. The bound is a memory policy; it is not a
   * revision of what this door witnessed.
   */
  readonly lastCommittedAt: string;
  readonly terminal: ProjectedTerminal | null;
  readonly activity: readonly ProjectedActivity[];
  readonly artifacts: readonly ProjectedActivity[];
  readonly speech: readonly ProjectedSpeech[];
}

/** A missing span strictly inside what this projection covers. */
export interface CoverageHole {
  readonly from: number;
  readonly through: number;
}

/**
 * A canonical fact this projection HOLDS which no door surface renders yet.
 *
 * Named so an unsupported fact becomes stated debt instead of a silent
 * disappearance. `payload_not_carried` means the occurrence is here but no road
 * has yet carried what it says; `not_yet_bound` means the fact is as complete as
 * its carrier can make it and the renderer has simply not adopted it.
 */
export interface CoverageDebt {
  readonly lane: ConversationLane;
  readonly kind: string;
  readonly occurrences: number;
  readonly reason: "not_yet_bound" | "payload_not_carried";
}

/**
 * What this projection is an account OF — never an instruction to anybody.
 *
 * A door reads `holes` to decide whether to ask its own recovery road for a
 * repair. This module neither performs nor schedules that repair, and a hole
 * changes nothing about what the retained facts mean.
 */
export interface ProjectionCoverage {
  readonly from: number;
  readonly through: number;
  readonly holes: readonly CoverageHole[];
  readonly contiguous: boolean;
  readonly owed: readonly CoverageDebt[];
}

/** How many occurrences one live projection keeps. Declared, never unbounded. */
export const CONVERSATION_SEGMENT_LIMIT = 500;

export interface ConversationProjectionOptions {
  /**
   * The retained-occurrence bound, per lane group. Omit for unbounded, which is
   * right for a transient fold of one already-bounded history page and wrong for
   * a subscription that runs all day.
   */
  readonly limit?: number;
}

export interface ConversationProjection {
  readonly sessionId: string;
  readonly segments: readonly ProjectedSegment[];
  readonly marks: readonly ProjectedMark[];
  readonly turns: readonly ProjectedTurn[];
  readonly coverage: ProjectionCoverage;
  readonly applied: number;
  readonly enriched: number;
  /**
   * A DIFFERENT occurrence arrived at a position already projected. The first
   * reading stands and the count rises: overwriting would make the conversation
   * depend on which contradiction arrived last. A door reading a rising count
   * owes exactly one bounded authoritative read.
   */
  readonly contradictions: number;
  readonly evicted: number;
  readonly withoutText: number;
  readonly highestSequence: number;
  readonly limit: number;
  /**
   * Bumped exactly when a ROW changed — words added, a row created, a row cut
   * back by the bound. Recording a canonical fact no row renders yet (a tool
   * receipt, a speech obligation, an unmapped runtime event) advances the
   * projection and its coverage but NOT this number.
   *
   * That distinction is the whole point: such a fact must be retained and named
   * as debt rather than dropped, and it must not cause a visible re-render for a
   * conversation whose words did not change. A door compares this to decide
   * whether to place state; it is not a version of the projection.
   */
  readonly rowsVersion: number;
  /**
   * Bumped exactly when a turn's CANONICAL TERMINAL first lands (return-circuit
   * A4) — never on the enrichment of an already-held terminal with the same
   * `eventId` (fuller `detail`, a later carrier), because that changes no road's
   * rendered outcome.
   *
   * A turn's terminal decides `complete`/`state` on the row the same fact grows,
   * so it is a row-relevant change — but `attach()` places it without touching
   * that row's own text or `parts`, which is the only thing {@link rowsVersion}
   * counts. Without a signal of its own, a terminal-only envelope (no new prose,
   * `turn.completed` on a turn whose last segment already committed) would leave
   * `rowsVersion` unchanged and a passive door would never learn the turn ended.
   * A door compares BOTH counters to decide whether to place state.
   */
  readonly terminalsVersion: number;
}

const EMPTY_SEGMENTS: readonly ProjectedSegment[] = Object.freeze([]);
const EMPTY_MARKS: readonly ProjectedMark[] = Object.freeze([]);
const EMPTY_TURNS: readonly ProjectedTurn[] = Object.freeze([]);
const EMPTY_HOLES: readonly CoverageHole[] = Object.freeze([]);
const EMPTY_DEBT: readonly CoverageDebt[] = Object.freeze([]);
const EMPTY_ACTIVITY: readonly ProjectedActivity[] = Object.freeze([]);
const EMPTY_SPEECH: readonly ProjectedSpeech[] = Object.freeze([]);

const EMPTY_COVERAGE: ProjectionCoverage = Object.freeze({
  from: 0,
  through: 0,
  holes: EMPTY_HOLES,
  contiguous: true,
  owed: EMPTY_DEBT,
});

/**
 * One projection, with its two SUMMARIES derived on read.
 *
 * `coverage` and `withoutText` are whole-projection answers: what span is held,
 * where the holes are, what is retained and not yet rendered, how many
 * occurrences arrived without their words. A surface asks them when it paints or
 * when it is deciding whether to request a repair — which is far less often than
 * a live rail commits. Computing them on every arriving frame is a full pass over
 * everything retained per event, and that is precisely the superlinear shape this
 * slice exists to remove.
 *
 * They are getters on a prototype rather than per-instance accessors on purpose:
 * defining an accessor on a fresh object transitions it out of its hidden class,
 * and doing that once per committed event cost more than the whole rest of the
 * fold. `toJSON` keeps them in the serialized form, so a derived answer is never
 * quietly missing from a receipt.
 *
 * Observationally pure: the arrays a summary is derived from are never written
 * again once the instance exists.
 */
class Projection implements ConversationProjection {
  readonly sessionId: string;
  readonly segments: readonly ProjectedSegment[];
  readonly marks: readonly ProjectedMark[];
  readonly turns: readonly ProjectedTurn[];
  readonly applied: number;
  readonly enriched: number;
  readonly contradictions: number;
  readonly evicted: number;
  readonly highestSequence: number;
  readonly limit: number;
  readonly rowsVersion: number;
  readonly terminalsVersion: number;

  private memoCoverage: ProjectionCoverage | null = null;
  private memoWithoutText: number | null = null;

  constructor(fields: {
    sessionId: string;
    segments: readonly ProjectedSegment[];
    marks: readonly ProjectedMark[];
    turns: readonly ProjectedTurn[];
    applied: number;
    enriched: number;
    contradictions: number;
    evicted: number;
    highestSequence: number;
    limit: number;
    rowsVersion: number;
    terminalsVersion: number;
  }) {
    this.sessionId = fields.sessionId;
    this.segments = fields.segments;
    this.marks = fields.marks;
    this.turns = fields.turns;
    this.applied = fields.applied;
    this.enriched = fields.enriched;
    this.contradictions = fields.contradictions;
    this.evicted = fields.evicted;
    this.highestSequence = fields.highestSequence;
    this.limit = fields.limit;
    this.rowsVersion = fields.rowsVersion;
    this.terminalsVersion = fields.terminalsVersion;
  }

  get coverage(): ProjectionCoverage {
    if (this.memoCoverage === null) {
      this.memoCoverage =
        this.segments.length === 0 && this.marks.length === 0
          ? EMPTY_COVERAGE
          : recomputeCoverage(
              this.segments,
              this.marks,
              recomputeDebt(this.segments, this.marks),
            );
    }
    return this.memoCoverage;
  }

  get withoutText(): number {
    if (this.memoWithoutText === null) {
      let count = 0;
      for (const segment of this.segments) if (!segment.textCarried) count += 1;
      this.memoWithoutText = count;
    }
    return this.memoWithoutText;
  }

  toJSON(): Record<string, unknown> {
    return {
      sessionId: this.sessionId,
      segments: this.segments,
      marks: this.marks,
      turns: this.turns,
      coverage: this.coverage,
      applied: this.applied,
      enriched: this.enriched,
      contradictions: this.contradictions,
      evicted: this.evicted,
      withoutText: this.withoutText,
      highestSequence: this.highestSequence,
      limit: this.limit,
      rowsVersion: this.rowsVersion,
      terminalsVersion: this.terminalsVersion,
    };
  }
}

export function emptyConversationProjection(
  sessionId: string,
  options: ConversationProjectionOptions = {},
): ConversationProjection {
  return new Projection({
    sessionId,
    segments: EMPTY_SEGMENTS,
    marks: EMPTY_MARKS,
    turns: EMPTY_TURNS,
    applied: 0,
    enriched: 0,
    contradictions: 0,
    evicted: 0,
    highestSequence: 0,
    limit: options.limit ?? Number.POSITIVE_INFINITY,
    rowsVersion: 0,
    terminalsVersion: 0,
  });
}

/**
 * Drop every projected fact and keep only this session's identity and bound.
 *
 * The one path allowed to call it is a declared contradiction, or a carrier
 * saying its replay window can no longer prove continuity. A HOLE must not call
 * it: a gap is a coverage statement, not a reason to forget what is already true.
 */
export function resetConversationProjection(
  projection: ConversationProjection,
): ConversationProjection {
  return emptyConversationProjection(projection.sessionId, {
    limit: Number.isFinite(projection.limit) ? projection.limit : undefined,
  });
}

// ——— identity and order ————————————————————————————————————————————————

/** Index of `sequence` in a sequence-ordered array, or `~insertionPoint`. */
/**
 * Index of `sequence` in a sequence-ordered array, or `~insertionPoint`.
 *
 * Every lookup this module makes — is this occurrence already held? where do
 * these words belong? — is this, against the ledger's own positions. The reducer
 * it replaces searched linearly and re-sorted the whole array on every arriving
 * frame, which is why its cost grew with the length of the conversation rather
 * than with the size of the news.
 */
function locate(ordered: readonly { readonly sequence: number }[], sequence: number): number {
  let low = 0;
  let high = ordered.length - 1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    const at = ordered[mid].sequence;
    if (at === sequence) return mid;
    if (at < sequence) low = mid + 1;
    else high = mid - 1;
  }
  return ~low;
}

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

/** Where a turn sits: its first spoken position, or its first position at all. */
export function turnOrderKey(turn: Pick<ProjectedTurn, 'firstProseSequence' | 'firstSequence'>): number {
  return turn.firstProseSequence > 0 ? turn.firstProseSequence : turn.firstSequence;
}

// ——— what a carrier actually carried ——————————————————————————————————

function scalars(
  value: ConversationLifecycleScalars | undefined,
): ConversationLifecycleScalars | undefined {
  if (!value) return undefined;
  let kept: Record<string, string> | null = null;
  for (const key of LIFECYCLE_KEYS) {
    const at = value[key];
    if (typeof at === "string" && at.length > 0) {
      if (kept === null) kept = {};
      kept[key] = at;
    }
  }
  return kept === null ? undefined : (kept as ConversationLifecycleScalars);
}

/** Fill only what is missing. A poorer copy can never take a field away. */
function enrichScalars(
  held: ConversationLifecycleScalars | undefined,
  arriving: ConversationLifecycleScalars | undefined,
): { value: ConversationLifecycleScalars | undefined; changed: boolean } {
  if (!arriving) return { value: held, changed: false };
  if (!held) return { value: arriving, changed: true };
  let merged: Record<string, string> | null = null;
  for (const key of LIFECYCLE_KEYS) {
    const incoming = arriving[key];
    if (typeof incoming !== "string" || incoming.length === 0) continue;
    if (typeof held[key] === "string") continue;
    if (merged === null) merged = { ...(held as Record<string, string>) };
    merged[key] = incoming;
  }
  return merged === null
    ? { value: held, changed: false }
    : { value: merged as ConversationLifecycleScalars, changed: true };
}

function receiptOf(
  value: ConversationActivityReceipt | undefined,
): ConversationActivityReceipt | undefined {
  if (!value) return undefined;
  const kept: Record<string, string> = {};
  let any = false;
  for (const key of RECEIPT_KEYS) {
    const at = value[key];
    if (typeof at === "string" && at.length > 0) {
      kept[key] = at;
      any = true;
    }
  }
  return any ? (kept as ConversationActivityReceipt) : undefined;
}

function enrichReceipt(
  held: ConversationActivityReceipt | undefined,
  arriving: ConversationActivityReceipt | undefined,
): { value: ConversationActivityReceipt | undefined; changed: boolean } {
  if (!arriving) return { value: held, changed: false };
  if (!held) return { value: arriving, changed: true };
  let merged: Record<string, string> | null = null;
  for (const key of RECEIPT_KEYS) {
    const incoming = arriving[key];
    if (typeof incoming !== "string" || incoming.length === 0) continue;
    if (typeof held[key] === "string") continue;
    if (merged === null) merged = { ...(held as Record<string, string>) };
    merged[key] = incoming;
  }
  return merged === null
    ? { value: held, changed: false }
    : { value: merged as ConversationActivityReceipt, changed: true };
}

const TERMINAL_OUTCOME: Readonly<Record<string, ProjectedTerminal["outcome"]>> = {
  "turn.completed": "completed",
  "turn.interrupted": "interrupted",
  "turn.failed": "failed",
};

// ——— coverage ——————————————————————————————————————————————————————————

function recomputeCoverage(
  segments: readonly ProjectedSegment[],
  marks: readonly ProjectedMark[],
  owed: readonly CoverageDebt[],
): ProjectionCoverage {
  const positions: number[] = [];
  let s = 0;
  let m = 0;
  while (s < segments.length || m < marks.length) {
    const left = s < segments.length ? segments[s].sequence : Number.POSITIVE_INFINITY;
    const right = m < marks.length ? marks[m].sequence : Number.POSITIVE_INFINITY;
    if (left <= right) {
      positions.push(left);
      s += 1;
      if (left === right) m += 1;
    } else {
      positions.push(right);
      m += 1;
    }
  }
  if (positions.length === 0) {
    return owed.length === 0 ? EMPTY_COVERAGE : { ...EMPTY_COVERAGE, owed };
  }
  const holes: CoverageHole[] = [];
  for (let at = 1; at < positions.length; at += 1) {
    const previous = positions[at - 1];
    const current = positions[at];
    if (current > previous + 1) holes.push({ from: previous + 1, through: current - 1 });
  }
  return {
    from: positions[0],
    through: positions[positions.length - 1],
    holes: holes.length === 0 ? EMPTY_HOLES : holes,
    contiguous: holes.length === 0,
    owed,
  };
}

/**
 * What is held and not yet rendered, grouped by kind.
 *
 * Deliberately derived from the retained facts rather than declared by a caller:
 * a door cannot forget to state a debt it never wrote down.
 */
function recomputeDebt(
  segments: readonly ProjectedSegment[],
  marks: readonly ProjectedMark[],
): readonly CoverageDebt[] {
  const byKey = new Map<
    string,
    { lane: ConversationLane; kind: string; reason: CoverageDebt["reason"]; occurrences: number }
  >();
  const note = (lane: ConversationLane, kind: string, reason: CoverageDebt["reason"]) => {
    const key = `${kind} ${reason}`;
    const held = byKey.get(key);
    if (held) held.occurrences += 1;
    else byKey.set(key, { lane, kind, reason, occurrences: 1 });
  };
  for (const segment of segments) {
    if (segment.textCarried) continue;
    note(
      segment.lane,
      segment.lane === "operator" ? "operator.message" : "assistant.segment",
      "payload_not_carried",
    );
  }
  for (const mark of marks) {
    // Every non-prose canonical fact this projection holds is, by construction, a
    // fact the A2 door does not render yet: A2 binds prose only. Naming them is
    // the difference between a deferred capability and a silent loss.
    note(
      mark.lane,
      mark.kind,
      mark.lifecycle || mark.activity ? "not_yet_bound" : "payload_not_carried",
    );
  }
  if (byKey.size === 0) return EMPTY_DEBT;
  return [...byKey.values()]
    .sort((left, right) =>
      left.kind < right.kind
        ? -1
        : left.kind > right.kind
          ? 1
          : left.reason < right.reason
            ? -1
            : left.reason > right.reason
              ? 1
              : 0,
    )
    .map((entry) => ({
      lane: entry.lane,
      kind: entry.kind,
      occurrences: entry.occurrences,
      reason: entry.reason,
    }));
}

// ——— one fold, and what it is allowed to touch —————————————————————————

/**
 * The scratch state of ONE call.
 *
 * Persistence is a property of what this module RETURNS, not of how it gets
 * there. A returned projection is never mutated again, so a call may copy each
 * array at most once — on its first write — and then build in place. That is why
 * folding a whole catch-up page costs one pass rather than one pass per event:
 * before this, projecting an n-event page allocated n copies of a growing array,
 * which made a bounded page quadratic in its own length.
 *
 * `mine` holds the turn and row objects THIS call created or copied. Only those
 * may be written through; anything reached from the input projection is somebody
 * else's value and is copied before it changes.
 */
interface Working {
  segments: readonly ProjectedSegment[];
  marks: readonly ProjectedMark[];
  turns: readonly ProjectedTurn[];
  ownsSegments: boolean;
  ownsMarks: boolean;
  ownsTurns: boolean;
  mine: Set<object>;
  applied: number;
  enriched: number;
  contradictions: number;
  evicted: number;
  rowsVersion: number;
  terminalsVersion: number;
  changed: boolean;
}

function segmentsOf(work: Working): ProjectedSegment[] {
  if (!work.ownsSegments) {
    work.segments = work.segments.slice();
    work.ownsSegments = true;
  }
  return work.segments as ProjectedSegment[];
}

function marksOf(work: Working): ProjectedMark[] {
  if (!work.ownsMarks) {
    work.marks = work.marks.slice();
    work.ownsMarks = true;
  }
  return work.marks as ProjectedMark[];
}

function turnsOf(work: Working): ProjectedTurn[] {
  if (!work.ownsTurns) {
    work.turns = work.turns.slice();
    work.ownsTurns = true;
  }
  return work.turns as ProjectedTurn[];
}

/** The turn at `at`, as a value this call may write through. */
function ownTurn(work: Working, at: number): Mutable<ProjectedTurn> {
  const turns = turnsOf(work);
  const turn = turns[at];
  if (work.mine.has(turn)) return turn as Mutable<ProjectedTurn>;
  const copy: Mutable<ProjectedTurn> = { ...turn };
  work.mine.add(copy);
  turns[at] = copy;
  return copy;
}

/** The row, as a value this call may write through — parts included. */
function ownRow(work: Working, row: ProjectedRow): Mutable<ProjectedRow> {
  if (work.mine.has(row)) return row as Mutable<ProjectedRow>;
  const copy: Mutable<ProjectedRow> = { ...row, parts: row.parts.slice() };
  work.mine.add(copy);
  return copy;
}

function findTurn(turns: readonly ProjectedTurn[], turnId: string): number {
  for (let at = 0; at < turns.length; at += 1) if (turns[at].turnId === turnId) return at;
  return -1;
}

/**
 * Place a turn at its order key.
 *
 * Turns are held in durable first-spoken order, never arrival order — the same
 * law the segments follow. Replaying a session backwards therefore produces the
 * same turn sequence as replaying it forwards, which is the only way two doors
 * that disconnected differently can converge.
 */
function placeTurn(work: Working, turn: ProjectedTurn, removeFrom: number): void {
  const turns = turnsOf(work);
  if (removeFrom >= 0) turns.splice(removeFrom, 1);
  const key = turnOrderKey(turn);
  let at = turns.length;
  for (let index = 0; index < turns.length; index += 1) {
    if (turnOrderKey(turns[index]) > key) {
      at = index;
      break;
    }
  }
  turns.splice(at, 0, turn);
}

// ——— the projection ————————————————————————————————————————————————————

function beginWork(projection: ConversationProjection): Working {
  return {
    segments: projection.segments,
    marks: projection.marks,
    turns: projection.turns,
    ownsSegments: false,
    ownsMarks: false,
    ownsTurns: false,
    mine: new Set<object>(),
    applied: projection.applied,
    enriched: projection.enriched,
    contradictions: projection.contradictions,
    evicted: projection.evicted,
    rowsVersion: projection.rowsVersion,
    terminalsVersion: projection.terminalsVersion,
    changed: false,
  };
}

function materialize(projection: ConversationProjection, work: Working): ConversationProjection {
  const segments = work.segments;
  const marks = work.marks;
  return new Projection({
    sessionId: projection.sessionId,
    segments,
    marks,
    turns: work.turns,
    applied: work.applied,
    enriched: work.enriched,
    contradictions: work.contradictions,
    evicted: work.evicted,
    highestSequence: Math.max(
      segments.length === 0 ? 0 : segments[segments.length - 1].sequence,
      marks.length === 0 ? 0 : marks[marks.length - 1].sequence,
    ),
    limit: projection.limit,
    rowsVersion: work.rowsVersion,
    terminalsVersion: work.terminalsVersion,
  });
}

/**
 * Fold ONE canonical occurrence into the conversation.
 *
 * Returns the IDENTICAL object when the occurrence changed nothing — a copy
 * already held with nothing new, an occurrence for another session, or an event
 * with no usable position. That identity is the contract a caller checks before
 * placing state, and it is what keeps a duplicate from becoming a second render.
 */
export function projectConversationEvent(
  projection: ConversationProjection,
  event: CanonicalConversationEvent,
): ConversationProjection {
  const work = beginWork(projection);
  apply(work, projection, event);
  return work.changed ? materialize(projection, work) : projection;
}

/**
 * Fold a batch as ONE operation.
 *
 * The result is exactly what folding the same events one at a time produces —
 * convergence does not depend on the order they are handed over in — but the
 * arrays are built once instead of once per event.
 */
export function projectConversationEvents(
  projection: ConversationProjection,
  events: readonly CanonicalConversationEvent[],
): ConversationProjection {
  if (events.length === 0) return projection;
  const work = beginWork(projection);
  for (const event of events) apply(work, projection, event);
  return work.changed ? materialize(projection, work) : projection;
}

function apply(
  work: Working,
  projection: ConversationProjection,
  event: CanonicalConversationEvent,
): void {
  if (event.sessionId !== projection.sessionId) return;
  if (!event.eventId) return;
  if (!Number.isFinite(event.sequence) || event.sequence < 1) return;
  const lane = laneOfEventKind(event.kind);
  if (lane === "operator" || lane === "assistant") {
    applyProse(work, event, lane);
    if (lane === "operator" && event.input && event.turnId) {
      const at = findTurn(work.turns, event.turnId);
      const row = at < 0 ? null : work.turns[at].operator;
      if (row && row.eventId === event.eventId && (
        (!row.input?.correlationKey && event.input.correlationKey)
        || (!row.input?.encoding && event.input.encoding)
        || (!row.input?.attachments && event.input.attachments)
      )) {
        ownTurn(work, at).operator = { ...row, input: { ...event.input, ...row.input } };
        work.rowsVersion += 1;
        work.changed = true;
      }
    }
  }
  else applyMark(work, event, lane);
  // The bound is held after every occurrence, never once per batch: an
  // out-of-order arrival inside a page must be able to land before anything is
  // dropped for it, which is only true if each fold is complete before the next.
  evict(work, projection.limit);
}

function applyProse(
  work: Working,
  event: CanonicalConversationEvent,
  lane: "operator" | "assistant",
): void {
  const carried = typeof event.text === "string" && event.text.length > 0;
  const at = locate(work.segments, event.sequence);

  if (at >= 0) {
    const held = work.segments[at];
    if (held.eventId !== event.eventId) {
      work.contradictions += 1;
      work.changed = true;
      return;
    }
    // A richer copy of an occurrence already held fills what is missing. A
    // poorer one is silence: it may not walk the row backwards.
    if (!carried || held.textCarried) return;
    const text = event.text as string;
    segmentsOf(work)[at] = { ...held, text, textCarried: true };
    work.enriched += 1;
    work.changed = true;
    contribute(work, held.turnId, event.sequence, text, event.eventId, held.committedAt, lane);
    return;
  }

  const segment: Mutable<ProjectedSegment> = {
    sequence: event.sequence,
    eventId: event.eventId,
    lane,
    text: carried ? (event.text as string) : "",
    textCarried: carried,
    committedAt: event.committedAt,
    firstCarrier: event.carrier ?? "unknown",
  };
  if (event.turnId !== undefined) segment.turnId = event.turnId;
  if (event.agentId !== undefined) segment.agentId = event.agentId;
  if (event.input) segment.input = event.input;
  const segments = segmentsOf(work);
  if (~at >= segments.length) segments.push(segment);
  else segments.splice(~at, 0, segment);
  work.applied += 1;
  work.changed = true;

  if (!event.turnId) return;
  touchTurn(work, event.turnId, event.sequence, event.committedAt);
  if (carried) {
    contribute(
      work,
      event.turnId,
      event.sequence,
      event.text as string,
      event.eventId,
      event.committedAt,
      lane,
    );
  }
}

/**
 * A turn exists as soon as any prose occurrence names it; its spoken span and
 * `lastCommittedAt` follow the prose positions retained for it, carried words or
 * not. Only a LATER position moves the time — an out-of-order arrival lands where
 * it belongs and says nothing about when the turn was last heard from.
 */
function touchTurn(work: Working, turnId: string, sequence: number, committedAt: string): void {
  const at = findTurn(work.turns, turnId);
  if (at < 0) {
    const turn: Mutable<ProjectedTurn> = {
      turnId,
      firstSequence: sequence,
      firstProseSequence: sequence,
      lastProseSequence: sequence,
      operator: null,
      assistant: null,
      deliveries: [],
      lastCommittedAt: committedAt,
      terminal: null,
      activity: EMPTY_ACTIVITY,
      artifacts: EMPTY_ACTIVITY,
      speech: EMPTY_SPEECH,
    };
    work.mine.add(turn);
    placeTurn(work, turn, -1);
    return;
  }
  const held = work.turns[at];
  const firstProse =
    held.firstProseSequence === 0 ? sequence : Math.min(held.firstProseSequence, sequence);
  const later = sequence > held.lastProseSequence;
  if (firstProse === held.firstProseSequence && !later && sequence >= held.firstSequence) return;
  const previousKey = turnOrderKey(held);
  const turn = ownTurn(work, at);
  turn.firstSequence = Math.min(turn.firstSequence, sequence);
  turn.firstProseSequence = firstProse;
  if (later) {
    turn.lastProseSequence = sequence;
    turn.lastCommittedAt = committedAt;
  }
  if (turnOrderKey(turn) !== previousKey) placeTurn(work, turn, findTurn(work.turns, turnId));
}

function contribute(
  work: Working,
  turnId: string | undefined,
  sequence: number,
  text: string,
  eventId: string,
  committedAt: string,
  lane: "operator" | "assistant",
): void {
  if (!turnId) return;
  const at = findTurn(work.turns, turnId);
  if (at < 0) return;
  const held = work.turns[at];
  const existing = lane === "operator" ? held.operator : held.assistant;

  // A SECOND THING THE PERSON SAID IS A SECOND MESSAGE, not more of the first.
  //
  // The part-joining below exists for ONE message arriving across a durable
  // window, which is what an operator row was when a turn was one prompt. A
  // steered delivery is a different message, committed under its own event id
  // at its own moment — appending it produced a sentence nobody sent. The
  // assistant lane is untouched: its prose genuinely does stream across many
  // events into one message.
  if (lane === "operator" && existing && existing.eventId !== eventId) {
    const turn = ownTurn(work, at);
    const deliveries = turn.deliveries as ProjectedRow[];
    const already = deliveries.find((row) => row.eventId === eventId);
    if (!already) {
      const row: ProjectedRow = {
        eventId,
        text,
        parts: [{ sequence, text }],
        from: sequence,
        through: sequence,
        committedAt,
      };
      // WHICH MESSAGE OPENED THE TURN IS A POSITION, NOT AN ARRIVAL. A page
      // that starts inside a steered turn, or a rail that delivers the steer
      // first, hands this fold the later message before the prompt; the prompt
      // is still the turn's opening row, and the steer still its own delivery.
      const opening = sequence < existing.from;
      if (opening) {
        work.mine.add(row);
        turn.operator = row;
      }
      turn.deliveries = [...deliveries, opening ? existing : row].sort((left, right) => left.from - right.from);
      work.rowsVersion += 1;
      return;
    }
    // The same delivery arriving across a window, or arriving twice: join it
    // by REPLACING the entry, so a snapshot another reader still holds is not
    // mutated underneath it — the same copy-on-write discipline `ownRow` keeps
    // for the prompt's row.
    if (sequence > already.through) {
      deliveries[deliveries.indexOf(already)] = {
        ...already,
        parts: [...already.parts, { sequence, text }],
        text: already.text + text,
        through: sequence,
      };
      work.rowsVersion += 1;
    }
    return;
  }

  if (!existing) {
    const row: ProjectedRow = {
      eventId,
      text,
      parts: [{ sequence, text }],
      from: sequence,
      through: sequence,
      committedAt,
    };
    work.mine.add(row);
    const turn = ownTurn(work, at);
    if (lane === "operator") turn.operator = row;
    else turn.assistant = row;
    work.rowsVersion += 1;
    return;
  }

  // The streaming case: this position is past everything the row holds, so the
  // words append and nothing is re-joined.
  if (sequence > existing.through) {
    const row = ownRow(work, existing);
    (row.parts as ProjectedPart[]).push({ sequence, text });
    row.text += text;
    row.through = sequence;
    if (row !== existing) {
      const turn = ownTurn(work, at);
      if (lane === "operator") turn.operator = row;
      else turn.assistant = row;
    }
    work.rowsVersion += 1;
    return;
  }

  const partAt = locate(existing.parts, sequence);
  if (partAt >= 0) return;
  const earliest = sequence < existing.from;
  const row = ownRow(work, existing);
  (row.parts as ProjectedPart[]).splice(~partAt, 0, { sequence, text });
  let joined = "";
  for (const part of row.parts) joined += part.text;
  row.text = joined;
  row.from = row.parts[0].sequence;
  row.through = row.parts[row.parts.length - 1].sequence;
  if (earliest) {
    row.eventId = eventId;
    row.committedAt = committedAt;
  }
  if (row !== existing) {
    const turn = ownTurn(work, at);
    if (lane === "operator") turn.operator = row;
    else turn.assistant = row;
  }
  work.rowsVersion += 1;
}

function applyMark(work: Working, event: CanonicalConversationEvent, lane: ConversationLane): void {
  const lifecycle = scalars(event.lifecycle);
  const activity = receiptOf(event.activity);
  const at = locate(work.marks, event.sequence);

  if (at >= 0) {
    const held = work.marks[at];
    if (held.eventId !== event.eventId) {
      work.contradictions += 1;
      work.changed = true;
      return;
    }
    const nextLifecycle = enrichScalars(held.lifecycle, lifecycle);
    const nextActivity = enrichReceipt(held.activity, activity);
    const observation = held.observation ?? event.observation;
    if (!nextLifecycle.changed && !nextActivity.changed && observation === held.observation) return;
    const enriched: Mutable<ProjectedMark> = { ...held, observation };
    if (nextLifecycle.value !== undefined) enriched.lifecycle = nextLifecycle.value;
    if (nextActivity.value !== undefined) enriched.activity = nextActivity.value;
    marksOf(work)[at] = enriched;
    work.enriched += 1;
    work.changed = true;
    attach(work, enriched);
    return;
  }

  const mark: Mutable<ProjectedMark> = {
    sequence: event.sequence,
    eventId: event.eventId,
    kind: event.kind,
    lane,
    committedAt: event.committedAt,
    firstCarrier: event.carrier ?? "unknown",
  };
  if (event.turnId !== undefined) mark.turnId = event.turnId;
  if (lifecycle !== undefined) mark.lifecycle = lifecycle;
  if (activity !== undefined) mark.activity = activity;
  if (event.observation) mark.observation = event.observation;
  const marks = marksOf(work);
  if (~at >= marks.length) marks.push(mark);
  else marks.splice(~at, 0, mark);
  work.applied += 1;
  work.changed = true;

  if (!event.turnId) return;
  const known = findTurn(work.turns, event.turnId);
  if (known < 0) {
    const turn: Mutable<ProjectedTurn> = {
      turnId: event.turnId,
      firstSequence: event.sequence,
      firstProseSequence: 0,
      lastProseSequence: 0,
      operator: null,
      assistant: null,
      deliveries: [],
      lastCommittedAt: event.committedAt,
      terminal: null,
      activity: EMPTY_ACTIVITY,
      artifacts: EMPTY_ACTIVITY,
      speech: EMPTY_SPEECH,
    };
    work.mine.add(turn);
    placeTurn(work, turn, -1);
  } else if (event.sequence < work.turns[known].firstSequence) {
    const previousKey = turnOrderKey(work.turns[known]);
    const turn = ownTurn(work, known);
    turn.firstSequence = event.sequence;
    if (turnOrderKey(turn) !== previousKey) {
      placeTurn(work, turn, findTurn(work.turns, event.turnId));
    }
  }
  attach(work, mark);
}

/** Put a non-prose fact on the turn it names — one mapping per lane, no guessing. */
function attach(work: Working, mark: ProjectedMark): void {
  if (!mark.turnId) return;
  const at = findTurn(work.turns, mark.turnId);
  if (at < 0) return;
  const held = work.turns[at];

  if (mark.lane === "terminal") {
    const outcome = TERMINAL_OUTCOME[mark.kind];
    if (!outcome) return;
    // ONE terminal per turn, and it is the canonical terminal event's. A second
    // arrival of the SAME occurrence enriches it; a DIFFERENT occurrence claiming
    // a second terminal is refused here and kept in `marks`, where the coverage
    // debt names it — the first canonical terminal stands.
    if (held.terminal && held.terminal.eventId !== mark.eventId) return;
    const firstLanding = held.terminal === null;
    const terminal: Mutable<ProjectedTerminal> = {
      eventId: mark.eventId,
      sequence: mark.sequence,
      kind: mark.kind,
      outcome,
      committedAt: mark.committedAt,
    };
    if (mark.lifecycle !== undefined) terminal.detail = mark.lifecycle;
    ownTurn(work, at).terminal = terminal;
    // Only the FIRST landing changes what a road renders (`outcome`, and
    // therefore `complete`/`state`). A later carrier enriching the same
    // occurrence with a fuller `detail` changes no road's presentation, so it
    // must not cost a render any more than any other enrichment does.
    if (firstLanding) work.terminalsVersion += 1;
    return;
  }

  if (mark.lane === "speech") {
    ownTurn(work, at).speech = mergeBySequence(held.speech, {
      speechId: mark.eventId,
      sequence: mark.sequence,
      committedAt: mark.committedAt,
    });
    return;
  }

  if (mark.lane !== "tool" && mark.lane !== "artifact" && !mark.observation) return;
  const activity: Mutable<ProjectedActivity> = {
    eventId: mark.eventId,
    sequence: mark.sequence,
    kind: mark.kind,
    committedAt: mark.committedAt,
  };
  if (mark.activity !== undefined) activity.receipt = mark.activity;
  if (mark.observation) activity.observation = mark.observation;
  const turn = ownTurn(work, at);
  if (mark.lane === "artifact") {
    turn.artifacts = mergeBySequence(held.artifacts, activity);
    work.rowsVersion += 1;
  }
  if (mark.lane !== "artifact") {
    turn.activity = mergeBySequence(held.activity, activity);
    work.rowsVersion += 1;
  }
}

function mergeBySequence<T extends { readonly sequence: number }>(
  ordered: readonly T[],
  value: T,
): readonly T[] {
  const at = locate(ordered, value.sequence);
  const next = ordered.slice();
  if (at >= 0) next[at] = value;
  else next.splice(~at, 0, value);
  return next;
}

/**
 * Hold the declared bound by dropping the OLDEST occurrence — and say so.
 *
 * The dropped position leaves its row too, so the projection never claims words
 * it no longer holds the positions for. A turn left holding nothing at all stops
 * being a turn.
 */
function evict(work: Working, limit: number): void {
  if (!Number.isFinite(limit)) return;
  while (work.segments.length > limit) {
    const oldest = work.segments[0];
    segmentsOf(work).shift();
    work.evicted += 1;
    if (oldest.turnId === undefined) continue;
    const at = findTurn(work.turns, oldest.turnId);
    if (at < 0) continue;
    const held = work.turns[at];
    const existing = oldest.lane === "operator" ? held.operator : held.assistant;
    if (!existing) continue;
    const partAt = locate(existing.parts, oldest.sequence);
    if (partAt < 0) continue;
    work.rowsVersion += 1;
    if (existing.parts.length === 1) {
      const turn = ownTurn(work, at);
      if (oldest.lane === "operator") turn.operator = null;
      else turn.assistant = null;
      if (turnHoldsNothing(turn)) {
        turnsOf(work).splice(findTurn(work.turns, oldest.turnId), 1);
      }
      continue;
    }
    const row = ownRow(work, existing);
    const parts = row.parts as ProjectedPart[];
    parts.splice(partAt, 1);
    if (partAt === 0) row.text = row.text.slice(existing.parts[0].text.length);
    else {
      let joined = "";
      for (const part of parts) joined += part.text;
      row.text = joined;
    }
    row.from = parts[0].sequence;
    row.through = parts[parts.length - 1].sequence;
    if (row !== existing) {
      const turn = ownTurn(work, at);
      if (oldest.lane === "operator") turn.operator = row;
      else turn.assistant = row;
    }
  }
  while (work.marks.length > limit) {
    marksOf(work).shift();
    work.evicted += 1;
  }
}

function turnHoldsNothing(turn: ProjectedTurn): boolean {
  return (
    turn.operator === null &&
    turn.assistant === null &&
    turn.terminal === null &&
    turn.activity.length === 0 &&
    turn.artifacts.length === 0 &&
    turn.speech.length === 0
  );
}
