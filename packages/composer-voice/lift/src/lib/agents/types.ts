// Lifted from: Saint Elmo Systems
// Mode: verbatim-partial
// Modifications: Drop storeConnection and ConnectionRequest, the account-secrets write (nothing in Fire calls it), and the import of its result type.
import type { CommittedFrame } from '@/declared/chunkDecode';
import type {
  AgentProfile,
  ProvidersSnapshot,
  SettingsDraft,
  VoiceInfo,
} from '@/lib/domain/types';
import type {
  AskField,
  InferenceRouteEvent,
  LifecycleEnvelope,
  NativeEventEnvelope,
} from '@/declared/chunkGrammar';
import type { SkillMaterializeReceipt } from '@/lib/skills/skill-materialize-client';
import { SkillMaterializeHttpError } from '@/lib/skills/skill-materialize-client';

export type TurnRequest = {
  endpoint: string;
  conversationId: string;
  userMessage: string;
  overrides?: Record<string, string>;
  /**
   * Operator attachments: Babel-local file paths minted by the agent's
   * /upload endpoint. The brain attaches them natively (Hermes image.attach);
   * the wrapper never inlines or re-encodes content.
   */
  images?: string[];
  /**
   * Possession, as THIS tab states it: the workspace resource ids this browser
   * holds a live handle for. A claim to REACH, checked against the grant and
   * never a substitute for it.
   *
   * It rides the turn request rather than a separate advertisement channel so
   * it is bound to this exact SSE stream by construction — which is what lets
   * the engine route a pooled runtime's tool call back to the one tab that
   * asked, and refuse rather than guess when two conversations could serve it.
   */
  workspaceResourceIds?: string[];
  operatorOrigin?: Record<string, unknown>;
  /**
   * Cancels the in-flight turn at the transport layer. Maps cleanly to
   * Swift `Task.cancel()` and Kotlin `coroutineContext.cancel()`. The
   * use case + adapter don't interpret it — they just forward.
   */
  abortSignal?: AbortSignal;
  /**
   * Where the engine's ADMISSION RECEIPT goes. It precedes this turn's own
   * frames and is not one of them: it is the engine stating that the turn
   * exists, under which canonical id, and where it runs. Handed over raw so the
   * caller reads it with the one receipt reader; the chunk grammar never sees
   * it (it would flatten an unmodelled frame to `raw`).
   */
  onAdmission?: (frame: unknown) => void;
  /**
   * Receives the engine's `turn_started` frame — the durable fact that this
   * turn's in-flight fence released and execution began. Its own sink rather
   * than a second meaning for {@link onAdmission}, because the two say
   * different things and a surface treats them differently.
   */
  onStarted?: (frame: unknown) => void;
  /**
   * Receives the engine's trailing `turn_committed` frame: which of the frames
   * this stream already showed are now committed, and at which sequence
   * (device-held contract, slice 2). Frames are shown before they are stored,
   * so this is the acknowledgement. Without a sink the frame is dropped — it
   * never reaches the chunk grammar either way.
   */
  onCommitted?: (frame: CommittedFrame) => void;
  /**
   * This door's idempotency key for the gesture that produced this turn.
   *
   * Not identity and not an address: the engine echoes it on the receipt so
   * this door can retire the pending send THIS turn answers, rather than
   * matching on "whatever came back for this conversation". It was being
   * minted here and dropped at every ingress, so every receipt returned
   * `correlationKey: null` and every reconciliation was a guess.
   */
  correlationKey?: string;
  /**
   * This delivery repeats a gesture that LEFT this door with its outcome
   * unknown (same key). The engine then consults the canonical record for the
   * key even in an existing conversation, and answers a key it already
   * admitted with that turn instead of running another.
   */
  gestureResend?: boolean;
  /**
   * The native thread this conversation IS, as the surface that listed it says
   * — carried so that speaking into a session selected from a runtime's own
   * list continues THAT session.
   *
   * Not identity and not authority. The engine re-derives this conversation's
   * canonical id from it using the request's own verified realm and door, and
   * refuses anything that does not match — so this narrows a bind to the exact
   * source the person picked and can never widen it to another. Absent for a
   * conversation the person just started, which is how a new session stays new.
   *
   * Without it the bind resolved the selection against the default FIRST page
   * of a fresh discovery: a session deeper than that page was listed, clicked,
   * spoken into — and a SECOND conversation was minted beside it.
   */
  selectedNativeSessionId?: string;
  /**
   * Server-resolved auth header(s) to attach to the upstream runtime call —
   * the signed-in user's `Authorization: Bearer <Clerk JWT>`. Resolved per-request in the `/api/*` route via
   * `runtimeAuthHeaders()`; the adapter merges it into the fetch and is
   * otherwise identity-blind. Plain string map → Rosetta-portable (no DOM
   * `HeadersInit`).
   */
  authHeaders?: Record<string, string>;
};

/**
 * Typed turn-stream lanes. Hermes (via Babel) multiplexes many semantic
 * channels; each gets its own lane here so control/status signals can never
 * render as conversation. Rosetta-portable: a discriminated union on `type`
 * maps to a Swift `enum` with associated values / Kotlin `sealed class`.
 *
 * Conversation lanes: `text`, `audio`. Everything else is a side-channel —
 * `notice` (engine control: queue/steer/slash), `thought`, `tool`, `plan`,
 * `usage`, `error` — and `done` carries why the turn ended.
 *
 * Council multiplexing: every lane may carry an optional `speaker` (the Babel
 * instance id) so a single `/council/turn` SSE can interleave N agents on one
 * stream and the FE can project each chunk to the right card. On the one-on-one
 * (`/turn`) path it's simply absent. Additive — the `never` guard is preserved
 * by keeping it OUT of the discriminant and folding it in via intersection.
 */
type WithSpeaker = {
  speaker?: string;
  native?: NativeEventEnvelope;
  lifecycle?: LifecycleEnvelope;
  /**
   * The receipt of the canonical event that COMMITTED this chunk
   * (return-circuit A3). Read off the persisted `DurableSessionEvent` by
   * `turn_execution.published_chunk` and transported verbatim. A door may not
   * derive any member — `eventKind` in particular is the canonical appender's
   * decision, and re-deciding it from `type` / `phase` / `reason` here would be
   * that decision written a second time, in a browser.
   */
  eventId?: string;
  turnId?: string;
  eventSequence?: number;
  eventKind?: string;
  eventSessionId?: string;
  committedAt?: string;
  /** Text/thought only: the assembled message this delta belongs to, and its offset in it. */
  segmentId?: string;
  segmentOffset?: number;
};

export type AgentChunk = WithSpeaker & (
  | { type: 'text'; delta: string }
  | { type: 'audio'; mimeType: string; data: string }
  // Session identity — the provider's OWN session id (Hermes `session_id`),
  // emitted as the first chunk of every turn. The front end keys its
  // transcript/activity by this so it mirrors Hermes truth instead of a
  // wrapper-minted placeholder. Identity, not conversation; never rendered.
  | { type: 'session'; sessionId: string }
  | InferenceRouteEvent
  | { type: 'progress'; description: string }
  | { type: 'notice'; level: 'info' | 'warn'; code?: string; text: string }
  | { type: 'thought'; delta: string }
  | {
      type: 'tool';
      phase: 'start' | 'progress' | 'complete';
      id: string;
      title?: string;
      status?: string;
      kind?: string;
      path?: string;
      // Gateway-transport richness (Hermes desktop parity): the display context
      // line, verbose args/result text, the one-line completion summary, wall
      // time, and the rendered inline diff (edits). All faithful pass-throughs.
      context?: string;
      argsText?: string;
      resultText?: string;
      summary?: string;
      durationS?: number;
      diffText?: string;
    }
  | { type: 'plan'; entries: { text: string; status: string }[] }
  // Delegation tree (Hermes subagent.* — the desktop agentsOverlay): spawned
  // workers with identity (id/parent/depth), goal, live tool/thinking text,
  // and per-branch rollups on complete. Faithful pass-through.
  | {
      type: 'subagent';
      phase: string;
      id?: string;
      parentId?: string;
      depth?: number;
      goal?: string;
      model?: string;
      taskIndex?: number;
      taskCount?: number;
      toolName?: string;
      text?: string;
      status?: string;
      summary?: string;
      durationS?: number;
      inputTokens?: number;
      outputTokens?: number;
      costUsd?: number;
      filesRead?: string[];
      filesWritten?: string[];
    }
  | {
      type: 'usage';
      // ── the runtime's own numbers, under the runtime's own names ─────────
      // `inputTokens` carried an adapter's `input + cache` sum until
      // 2026-09-19, so a figure Fire computed arrived wearing the name the
      // provider uses for a different quantity.
      inputTokens?: number;
      cachedInputTokens?: number;
      cacheCreationInputTokens?: number;
      outputTokens?: number;
      /** Only where the runtime publishes a total of its own. */
      totalTokens?: number;
      /** Runtime-reported effective context/compaction limit. Never inferred. */
      contextWindowTokens?: number;
      /** Provider's own cost tally (claude_cli result.total_cost_usd). */
      costUsd?: number;
      // ── computed by an adapter, named so neither reads as the other ──────
      inputTokensWithCache?: number;
      totalTokensComputed?: number;
      /** Live context occupancy, distinct from cumulative usage. Still an
       *  adapter's subtraction over the runtime's latest snapshot. */
      contextUsedTokens?: number;
    }
  // Media/file lanes — agents surface artifacts as on the Hermes desktop.
  // `data` is inline base64 (small payloads); `uri` is a Babel artifact handle
  // (large/binary/files) fetched on demand. Smartly switchboarded by Babel.
  | {
      type: 'image';
      mimeType: string;
      data?: string;
      uri?: string;
      alt?: string;
      // `name`/`path`/`size` carry the source artifact's honest identity so the
      // UI can label it and offer Copy path (the bare handle can't do that).
      name?: string;
      path?: string;
      size?: number;
      toolId?: string;
    }
  | { type: 'diff'; path: string; oldText?: string; newText: string; toolId?: string }
  | { type: 'terminal'; output: string; exitCode?: number; truncated?: boolean; toolId?: string }
  | {
      type: 'file';
      uri: string;
      name?: string;
      // Source filesystem path (when known) — backs the UI's Copy path control.
      path?: string;
      mimeType?: string;
      size?: number;
      title?: string;
      toolId?: string;
    }
  | {
      type: 'error';
      message: string;
      code?: string;
      retryable?: boolean;
      requestId?: string;
      correlationId?: string;
    }
  // Generic structured card, split from prose at the reasoner seam: the text
  // lane carries displayed words and the card lane carries tagged data.
  | { type: 'card'; tag: string; payload: string }
  // Dangerous-command consent: the agent parked on a flagged tool and is asking
  // the operator to approve/deny. Rendered as an actionable card in the activity
  // pane; answered via the consent endpoint or by voice. requestId routes the answer.
  | {
      type: 'consent';
      requestId: string;
      command: string;
      description: string;
      /** The decisions THIS native request offers, in the runtime's own words
       *  (value = the consent vocabulary). Absent: a pre-contract producer. */
      options?: { value: string; label: string; detail?: string }[];
    }
  // Operator ask — the brain parked its turn on a question to the operator:
  // `clarify` (question, optional multiple-choice), `sudo` (masked password),
  // `secret` (masked value; empty answer = skip). Hermes's clarify.request /
  // sudo.request / secret.request, answered via the ask endpoint (or by voice
  // for clarify). requestId routes the answer back to the parked turn.
  | {
      type: 'ask';
      kind: 'clarify' | 'sudo' | 'secret';
      requestId: string;
      prompt: string;
      choices?: string[];
      masked?: boolean;
      meta?: string;
      // The interaction contract: one ask carries N fields, so a runtime that
      // asked three questions is not flattened to its first. The legacy members
      // above stay the first field's projection.
      title?: string;
      detail?: string;
      interactionClass?: string;
      runtime?: string;
      fields?: AskField[];
    }
  // The turn is parked on a capability only THIS tab can reach — a folder handle
  // the person handed to this browser. Unlike `consent`/`ask`, what goes back is
  // not a person's answer but an OBSERVED CONSEQUENCE, so it cannot ride the ask
  // lane (which coerces every value to string[]). Answered via /api/capability
  // with a JSON `result`. requestId routes it back to the parked tool call.
  | {
      type: 'capability';
      requestId: string;
      interactionClass: string;
      tool: string;
      resourceId: string;
      args?: Record<string, unknown>;
      instance?: string;
    }
  // Faithful catch-all: an ACP update Babel doesn't model yet. Carried so the
  // envelope is lossless — the UI surfaces it as an unmapped event, never drops it.
  | { type: 'raw'; method: string; payload: unknown }
  // `pendingShared`: the executor showed this ending but shared history has not
  // acknowledged it (kept on the executor's machine, replayed at the
  // conversation's next admission). Never set on a receipted `done`.
  | { type: 'done'; reason?: 'complete' | 'cancelled' | 'error'; pendingShared?: true }
  // Council terminal beat marker — who spoke, who passed, per-agent errors.
  // Only emitted on the `/council/turn` stream; never on `/turn`.
  | { type: 'council_done'; spoke: string[]; passed: string[]; errors: Record<string, string> }
  // Council cybernetics (both `/council/turn`-only). `beat_order` announces the
  // planned speaking order up front (who's on deck). `speaker_state` is the live
  // per-agent phase as the beat walks the room: reading (being polled), passed
  // (declined), speaking (took the floor).
  | { type: 'beat_order'; sequence: string[] }
  | { type: 'speaker_state'; phase: 'reading' | 'passed' | 'speaking' }
  // Skin-derived visual identity. T1 owns the lane; accentIntent is the shared
  // tolerant T24 vocabulary, never a literal pigment.
  | {
      type: 'identity';
      profile: string;
      agentName: string;
      accentIntent: 'warm' | 'cool' | 'crimson' | 'neutral';
      responseLabel?: string;
      toolPrefix?: string;
    }
);

/**
 * Adapter contract. One implementation today (`http`) — others (WebSocket,
 * federated mesh) can swap in without touching the Use Case or ViewModels.
 *
 * Rosetta-portable: the input/output shapes carry no React, no DOM, no
 * Next.js types.
 */
/** One entry of the connector catalog (babel/connectors/*.yaml), surfaced so
 * the agent-edit drawer can offer a per-agent toggle. Toggling writes
 * `mcp_toggles.<name>`, which every runtime reads identically. */
export type ConnectorInfo = {
  name: string;
  displayName: string;
  description?: string;
  authPattern?: string;
  identityScope?: string;
  toolCount?: number;
  readToolCount?: number;
  dispatchToolCount?: number;
  enabled?: boolean | null;
  /** Per-account readiness (ADR-0032 amendment): can THIS signed-in account use
   *  it — auth-less by construction, or a stored connection exists. False ⇒ the
   *  door renders the greyed "Login to enable" state, never a falsely-on toggle. */
  connected?: boolean;
};

/**
 * Server-resolved auth header(s) for an upstream runtime call — the signed-in
 * user's Clerk JWT. Every read method
 * accepts it so the BFF route can carry the caller's identity through to the
 * runtime; `streamTurn` carries it on {@link TurnRequest.authHeaders} instead.
 * Plain string map with no DOM
 * `HeadersInit` in the Rosetta-portable contract.
 */
export type AuthHeaders = Record<string, string>;

export type ObserveTurnRequest = {
  endpoint: string;
  sessionId: string;
  turnId: string;
  afterSequence: number;
  abortSignal?: AbortSignal;
  authHeaders?: AuthHeaders;
};

export type TurnObservationBatch = {
  cursor: number;
  terminal: boolean;
  chunks: AgentChunk[];
};

// The canonical shape lives with its transport (skill-materialize-client.ts),
// the same way `StoreConnectionResult` lives with `@/lib/domain/settings` —
// AgentClient consumes it, never redefines it.
export type { MaterializedFile, SkillMaterializeReceipt } from '@/lib/skills/skill-materialize-client';
export { SkillMaterializeHttpError };
export type SkillMaterializeResult = SkillMaterializeReceipt;

/**
 * A `PUT /agents/{instance}/settings` rejection, carrying the runtime's real
 * status and message (e.g. a 400 "model_default was not offered" or a 409
 * "no live or declared model choices"). Mirrors {@link SkillMaterializeHttpError}:
 * without a typed error, the settings API route's catch-all folds every
 * non-`AgentAccessError` into a generic 502, discarding the runtime's truthful,
 * specific reason and leaving the caller unable to tell an unresolved route
 * from a network fault.
 */
export class SettingsPutHttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'SettingsPutHttpError';
    this.status = status;
  }
}

/**
 * A `POST /api/chat` rejection — the DOOR's own hop, not the runtime's.
 *
 * Same reason as {@link SettingsPutHttpError}, at the one boundary where it
 * mattered most and did not exist. `streamTurn` used to throw a bare
 * `Error("Turn request failed (403)")`, so the status — the only fact
 * separating "this door refused" from "the engine refused" from "the network
 * broke" — survived only inside a display string. On 2026-08-20 the engine
 * proved it had received no turn at all while the transcript said only that a
 * connection dropped. The status is now a field.
 */
export class TurnDispatchHttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'TurnDispatchHttpError';
    this.status = status;
  }
}

export interface AgentClient {
  fetchIdentity(
    endpoint: string,
    authHeaders?: AuthHeaders,
    includeLiveModels?: boolean,
  ): Promise<AgentProfile>;
  streamTurn(req: TurnRequest): AsyncIterable<AgentChunk>;
  observeTurn(req: ObserveTurnRequest): Promise<TurnObservationBatch>;
  fetchVoices(endpoint: string, authHeaders?: AuthHeaders): Promise<VoiceInfo[]>;
  fetchConnectors(endpoint: string, authHeaders?: AuthHeaders): Promise<ConnectorInfo[]>;
  fetchProviders(endpoint: string, authHeaders?: AuthHeaders): Promise<ProvidersSnapshot>;
  putSettings(endpoint: string, draft: SettingsDraft, authHeaders?: AuthHeaders): Promise<AgentProfile>;
  /**
   * Synchronously trigger the real fetch/unseal/verify/render chain for one
   * skill handle, for THIS agent's actual runtime, and return the honest
   * result. Throws {@link SkillMaterializeHttpError} on a non-2xx response —
   * never resolves a fabricated "materialized: true".
   */
  materializeSkill(
    endpoint: string,
    handle: string,
    runtime: string,
    authHeaders?: AuthHeaders,
  ): Promise<SkillMaterializeResult>;
}
