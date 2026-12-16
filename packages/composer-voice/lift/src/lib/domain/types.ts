// Lifted from: Saint Elmo Systems
// Mode: verbatim
// Modifications: none
import type { AgentState as RuntimeAgentState } from '@/contracts/contracts.generated';
import type { ProviderSourcesState } from '@/lib/domain/settings';

export type AgentEndpoint = string;

export type AgentState =
  | { kind: 'live'; intent: string }
  | { kind: 'hold'; reason: string }
  | { kind: 'monitor' }
  | { kind: 'armed' };

/**
 * Reasoning effort. THE VOCABULARY IS THE RUNTIME'S, NOT FIRE'S.
 *
 * This was `'low' | 'medium' | 'high'`, and the contract carried a matching
 * closed enum whose own description called itself "the ONE vocabulary".
 * Against the operator's live Codex on 2026-08-29 that could only REFUSE rungs
 * their own models advertise: `model/list` publishes `supportedReasoningEfforts`
 * per model, and `gpt-5.6-sol` offers `xhigh`, `max` and `ultra` besides.
 *
 * What a door may OFFER now comes from the model's own disclosure
 * (`runtimeEffortControl`); what a value MEANS belongs to the provider.
 */
export type Effort = string;

/**
 * The wire shape of `AuthoredChoice` (contracts `openapi.json`), as the door
 * reads it. Values are the runtime's own words, verbatim; `null` is "none
 * pinned" and never becomes a Fire default here.
 */
export type AuthoredInferenceChoice = Readonly<{
  revisionId: string;
  provider: string;
  runtimeId: string;
  custody: InferenceCustody;
  deviceId: string | null;
  model: string | null;
  effort: string | null;
  providerReportId: string;
  issuedAt: number;
}>;

/**
 * A permission mode in the SELECTED RUNTIME'S OWN vocabulary (ADR-0147 §7):
 * a Claude `--permission-mode`, a Codex approval preset, or a Hermes
 * `approvals.mode`. Never enumerated here — the engine publishes each agent's
 * family list as `permissionModes`, transcribed from the pinned runtime's
 * source, and this door renders exactly that.
 */
export type PermissionMode = string;

/** One permission mode exactly as its runtime names and describes it. */
export type NativePermissionModeOption = { id: string; label: string; hint: string; effectiveId?: string; effectiveHint?: string; selectable?: boolean };

/** How much of the system an agent may act on — its reach, editable after birth
 *  (ADR-0043 birth ≡ edit). `full` = can dispatch + change things; `read_only` =
 *  may look but not act; `none` = converses only. Mirrors the engine DispatchScope
 *  enum + the generated contract. */
export type DispatchScope = 'full' | 'read_only' | 'none';

/** Which CLI brain answers a turn for this instance. `hermes_acp` is the
 * legacy in-session ACP escape hatch Babel still honors per identity.json. */
export type ReasoningMode = 'auto' | 'claude_cli' | 'hermes_local' | 'hermes_acp' | 'codex_local';

/** The immutable identity kind fixed at birth (ADR-0043). Mirrors the contract
 *  `AgentKind`. Concierge = a Babel front-of-house agent; Expert = a Hermes
 *  specialist. Read-only after birth — the editor displays it, never edits it. */
export type AgentKind = 'concierge' | 'expert';

/** The canonical function domains an agent performs (1–3, ordered by priority).
 *  Mirrors the contract `AgentFunctionDomain`. Part of the sovereign identity
 *  (ADR-0043) — editable after birth, unlike `agentKind`. */
export type AgentFunctionDomain =
  | 'strategy'
  | 'tactics'
  | 'design'
  | 'copywriting'
  | 'production'
  | 'distribution'
  | 'evaluation';

export type IdentitySource = 'local' | 'cloud';

/**
 * Provenance of a roster entry. Local-folder entries were discovered by
 * walking a Babel installation's `state/` directory; the Switch Board owns
 * spawning the runtime when one of these is picked for a session. Remote-url
 * entries point at someone else's running Babel — the room never spawns
 * those, it just talks to them.
 */
export type AgentSource = 'local-folder' | 'remote-url';

/**
 * Roster-config entry. Just enough to address an agent and render their
 * operator-view state. Everything else is fetched from `<endpoint>/identity`.
 */
export type AgentReference = {
  /** Immutable canonical identity. Endpoints and names remain routing aliases. */
  agentId?: string;
  endpoint: AgentEndpoint;
  state: AgentState;
  source: AgentSource;
  /** Instance name for local-folder agents (the state/<name>/ key). */
  name?: string;
  /** Cached display label from identity.json — populated at discovery time. */
  label?: string;
  /** Cached monogram — populated at discovery time. */
  monogram?: string;
  /**
   * Server-derived runtime state from GET /instances (the One Agents Truth
   * honesty gate).
   *
   * **In memory only, for the life of this tab.** It is a fresh engine verdict
   * about what the next action will find, so `roster.ts` refuses to serialize it
   * (ADR-0125 §10) and a cold launch therefore always begins without one. Absent
   * means "no fresh authority has answered yet" — which the rail projects as
   * `checking`, never as a verdict.
   */
  runtimeState?: RuntimeAgentState;
  /**
   * Runtime verdict — can this agent actually answer a turn right now. Same
   * lifetime rule as `runtimeState`: never persisted, never restored.
   * Undefined when unknown; never treated as "not runnable" on absence.
   */
  runnable?: boolean;
};

/**
 * Returned by `GET <endpoint>/identity`. The optional fields are introduced
 * by Babel's settings-and-catalogs dispatch; older Babels return undefined.
 */
export type AgentProfile = {
  id: string;
  label: string;
  monogram: string;
  /** Server-resolved winning portrait URL (uploaded ?? generated). */
  avatarImage?: string;
  /** The agent's SOUL — persona / identity prose (ADR-0043). Read from the
   *  runtime-canonical file (SOUL.md / persona.md), editable after birth. */
  persona?: string;
  /** The immutable identity kind (Concierge / Expert), fixed at birth. The
   *  editor displays it read-only; it is never sent back through an edit. */
  agentKind?: AgentKind;
  /** The agent's function domains (1–3, ordered). Part of the sovereign
   *  identity — editable after birth (ADR-0043). */
  functions?: AgentFunctionDomain[];
  voiceHint?: string;
  capabilities: ('text' | 'audio')[];
  controllableSettings?: {
    model?: string[];
    /**
     * The fields THIS participant offers for authoring, in agent-field-policy
     * field names — declared by the engine, never inferred here.
     *
     * An Agent declares its canonical editable identity plus the operational
     * settings its endpoint accepts; a runtime door declares only `voice_id`,
     * because a door owns no identity to author (ADR-0120 §1/§4). Undefined
     * means the endpoint has not been taught to declare — NOT that everything
     * is editable. See `editableFieldsFor`.
     */
    editable?: string[];
  };
  /**
   * WHAT THE PERSON AUTHORED — never the router's projection (that is
   * `effectiveModel`) and never a hard-coded family default. `undefined` means
   * no model has been pinned, which is a real state: the authority's own vendor
   * default runs. Every picker marks this row "On", so inventing a value here
   * is how `Sonnet 5 — On` appeared beside a settings save that refused it.
   */
  modelDefault?: string;
  /** WHICH authority the pin was authored against (Chain 1). */
  inferenceCustody?: InferenceCustody;
  /** The exact device, when custody is `device_native`. */
  inferenceDeviceId?: string;
  /** The provider report durably authored with this device-native choice. */
  providerReportId?: string;
  /** Exact provider-native provenance behind this read's current choices. */
  currentProviderReportId?: string;
  currentInferenceProvider?: string;
  currentInferenceRuntimeId?: string;
  currentInferenceDeviceId?: string;
  /**
   * QUARANTINED legacy compatibility carrier. New provider-native reads use
   * the current ProviderReport provenance above.
   */
  capabilitySnapshot?: CapabilitySnapshotView;
  capabilitySnapshotId?: string;
  /** May this agent be saved with NO explicit model pin right now? */
  modelUnpinnedAllowed?: boolean;
  /**
   * THE AGENT'S ONE CURRENT INFERENCE CHOICE (2026-09-02) — the immutable
   * Authored Choice record the engine persisted and read back: provider,
   * runtime, custody/device, model AND effort, with the revision that names
   * it. Both pickers render "current" from THIS field through
   * `currentInference` (`lib/inference/agent-inference-choice.ts`) and both
   * write it through the same `PUT /api/settings`; `modelDefault`/`effort`
   * below are the engine's projection of the same record and never a second
   * authority. `undefined` = the Agent has authored no choice.
   */
  authoredChoice?: AuthoredInferenceChoice;
  /** Why a stored record was refused on readback (never-authored is `undefined`). */
  authoredChoiceRefusal?: string;
  /**
   * WHICH OF THREE STATES the Agent's choice is in, named by the engine
   * (Strangler cut 4): `authored` (the record above), `unauthored` (no record
   * and nothing stands in for it), `unavailable` (the plane could not answer,
   * or the record is not this person's). A door never infers "blank" from a
   * null.
   */
  inferenceChoiceState?: 'authored' | 'unauthored' | 'unavailable';
  /**
   * WHAT THE SELECTED RUNTIME DISCLOSED for this read: `exact_report` (the
   * offer rows are its own), `login_only` (a signed-in runtime with a silent
   * catalog; unpinned is the one lawful choice), `none` (no ProviderReport
   * rested for this runtime/holder), `unavailable` (the rested evidence could
   * not be read — an outage, corruption or a failed seal; never "nothing").
   */
  /**
   * HERMES'S OWN INVENTORY for this Agent, as Hermes published it
   * (`model.options` → `jarvis.hermes_model_inventory`): its providers, its
   * model ids, its labels, its `authenticated` flags, its warnings and its
   * capability map. THE row authority for a Hermes agent's picker, on both
   * surfaces.
   *
   * `undefined` = not a Hermes agent, or Hermes was not asked / did not answer.
   * An EMPTY array = Hermes answered and lists no providers, which is a
   * different sentence and must render differently (ADR-0041 rule 7).
   *
   * Before 2026-09-03 there was no such field: Fire built the Hermes picker
   * from its own Codex/Claude ProviderReports filtered by a Fire-held provider
   * table, which hid every provider Hermes could actually run that Fire had no
   * row for.
   */
  hermesSelection?: { provider: string | null; model: string | null; effort: string | null;
    reasoning_options?: { text: string; display?: string; meta?: string }[] } | null;
  hermesNativeOffer?: ProviderSourcesState[];
  runtimeDisclosure?: 'exact_report' | 'login_only' | 'none' | 'unavailable' | 'not_requested';
  /** Machine-readable detail when `runtimeDisclosure` is `unavailable`. */
  runtimeDisclosureReason?: string;
  /** Reasoning effort knob — the engine's projection of `authoredChoice.effort`. */
  effort?: Effort;
  /** Selected voice ID for TTS. */
  voiceId?: string;
  /** Per-agent MCP server allowlist (true = enabled). */
  mcpToggles?: Record<string, boolean>;
  /** Per-agent Claude built-in tool allowlist. */
  toolToggles?: Record<string, boolean>;
  /** The stored permission selection (a runtime's own mode id, or a legacy
   *  Fire word an older identity still carries). */
  permissionMode?: PermissionMode;
  /** The vocabulary family this agent's turns run on (`claude` | `codex` |
   *  `hermes`), as the engine resolved it. Absent = not yet resolvable. */
  permissionFamily?: string;
  /** THE runtime's own modes for this agent — the only list a picker may
   *  render. Empty = the runtime disclosed none; the picker shows nothing. */
  permissionModes?: NativePermissionModeOption[];
  /** The native id the STORED selection (or a conversation override) resolves
   *  to — the REQUESTED mode, in the runtime's own word. This is what Fire
   *  would ask for; it is never a claim that the runtime has agreed. */
  permissionModeNative?: string;
  /** Which CLI brain answers a turn — claude / hermes / codex. */
  reasoningMode?: ReasoningMode;
  /** Caller-aware provider family selected by the router. Display-only: this
   *  never converts authored `auto` intent into an operator pin. */
  effectiveReasoningMode?: ReasoningMode;
  /** Router-projected model for the effective provider family. A live turn's
   *  route event outranks this prospective read. */
  effectiveModel?: string;
  /** Hermes profile name backing this agent (hermes_local only). */
  hermesProfile?: string;
  /** How much of the system this agent may act on (ADR-0043 birth ≡ edit). */
  dispatchScope?: DispatchScope;
  /** Source of entity-core identity fields returned by the runtime. */
  identitySource?: IdentitySource;
  /** Stable cloud agent id when this profile is cloud catalog backed. */
  agentId?: string;
  /** Canonical runtime family from the cloud catalog (`babel`, `hermes`, ...). */
  runtimeFamily?: string;
  /** True when runtime family changes must be written through cloud. */
  runtimeLocked?: boolean;
};

export type AgentView = AgentReference & {
  profile: AgentProfile | null;
};

export type Speaker = 'operator' | { endpoint: AgentEndpoint };

export type TurnSource = 'text' | 'voice';

/**
 * A failure of THIS DOOR's own transport, in the door's own words.
 *
 * Never a runtime refusal — the engine may have admitted the turn and be
 * answering it right now. Each member names the exact hop that could not
 * complete, so a surface can say which one without inventing a verdict:
 *
 * * `dispatch_rejected` — the door's own `/api/chat` hop answered non-OK, so
 *   the words did not reach the engine's turn route through this door. Carries
 *   that hop's real status.
 * * `dispatch_unanswered` — the dispatch ran to completion and no admission
 *   receipt ever named the gesture.
 * * `socket_closed` — the wire that was carrying the answer went away.
 */
export type DoorTransportFailure = {
  kind: 'dispatch_rejected' | 'dispatch_unanswered' | 'socket_closed';
  /** The door hop's own HTTP status, where the hop produced one. */
  status?: number;
  /** The door's own sentence. Never copied from a runtime. */
  detail?: string;
};

/**
 * A media/file artifact an agent surfaced during a turn — the same things it
 * would render on the Hermes desktop. `data` is inline base64; `uri` is an
 * artifact handle resolved via the artifact proxy (see resolveArtifactUrl).
 */
export type Artifact = { eventId?: string; sequence?: number } & (
  | { kind: 'image'; mimeType: string; data?: string; uri?: string; alt?: string; name?: string; path?: string; size?: number }
  /**
   * `toolId` names the tool call this edit came out of, where the runtime named
   * one. It is a JOIN, not decoration.
   *
   * A runtime that publishes an edit as its own canonical `diff` chunk and one
   * that only hangs `diffText` on the tool chunk are describing the SAME edit,
   * and a door talking to either generation must show it exactly once. Matching
   * on the tool call is how the canonical copy supersedes the legacy one in
   * place rather than standing beside it — an identity the wire already carries,
   * never a comparison of the diff's own text.
   */
  | { kind: 'diff'; path: string; oldText?: string; newText: string; toolId?: string }
  | { kind: 'terminal'; output: string; exitCode?: number; truncated?: boolean }
  | { kind: 'file'; uri: string; name?: string; path?: string; mimeType?: string; size?: number; title?: string });

/**
 * ONE turn, in a conversation of any size.
 *
 * `speaker` has always been per-TURN rather than per-pane, which is why this
 * type needed no widening to carry a room: a 1:1 conversation is the case
 * where every agent turn happens to name the same endpoint. The second type
 * that used to sit beside it — `BoardMeetingTurn`, `{kind: 'operator' |
 * 'agent'}` — was isomorphic to this one, and having both is what let a room
 * grow a second transcript instead of being rendered by the conversation's.
 */
export type Turn = {
  cards?: (import('@/lib/session-cards').SessionCard & { eventId: string; turnId: string; sequence: number })[];
  runtime?: import('@/shared/transcript-widgets').TranscriptActivityState;
  input?: import('@/declared/conversationProjection').ProjectedInput;
  id: string;
  speaker: Speaker;
  content: string;
  createdAt: string;
  /** How the turn was authored. Absent where the source does not record it —
   *  a room's durable stream does not, and must not be given a guess. */
  source?: TurnSource;
  complete?: boolean;
  /**
   * Set only on a non-completed assistant turn recovered from the durable
   * event stream (ADR-0078 Slice 8) — an honest marker, never inferred.
   *
   * `unconfirmed` is the OPERATOR-row member, and it is the one state here that
   * describes this door rather than the backend: the words were dispatched and
   * their admission was never witnessed (`observation_lost`, or the socket
   * carrying the answer closed). The engine may have admitted the turn. Saying
   * `failed` would be a verdict nothing witnessed, and deleting the row was the
   * same verdict in a costume.
   */
  state?: 'failed' | 'interrupted' | 'streaming' | 'unconfirmed';
  /**
   * What went wrong, where the source has WORDS for it. `state: 'failed'` says
   * a turn failed; this says what the runtime called it. A surface with only
   * the former shows only the former — it never invents a sentence.
   */
  error?: string;
  /**
   * WHY this door could not witness the admission — the DOOR's own typed
   * vocabulary, deliberately separate from {@link error}, which carries what a
   * RUNTIME called a failure.
   *
   * The distinction is the whole point. On 2026-08-20 a Fire message showed
   * "The connection dropped before this was confirmed" and nothing else, while
   * the engine's access log proved no turn request of any shape had arrived.
   * The door knew its own hop had failed and threw that fact away, so the only
   * surviving evidence pointed at a runtime that had never been asked. Keeping
   * it typed means a door-side refusal stays a door-side refusal and is never
   * promoted into a runtime verdict nobody witnessed.
   */
  unwitnessed?: DoorTransportFailure;
  /** Media/files the agent surfaced during this turn. */
  artifacts?: Artifact[];
  /**
   * An OPERATOR turn this door has dispatched but the engine has not yet
   * admitted — optimism, shown as optimism.
   *
   * The engine is the only admission authority (ADR-0110/0111), so until its
   * receipt arrives there is no canonical turn: rendering the operator's words
   * identically to an admitted turn told them "sent" about something that could
   * still be refused. Cleared by the receipt, and never set on anything the
   * engine authored.
   */
  pending?: boolean;
  /**
   * Canonical identities preserved from the durable ledger (One History
   * Authority H2) — present exactly when the read path carried them. A door
   * never mints, infers, or repairs these; their absence marks a row projected
   * before identities were carried, and reconciliation falls back to the
   * legacy rules for such rows.
   */
  turnId?: string;
  eventId?: string;
  /** The shared projection's canonical turn order, preserved through cache merges. */
  turnOrder?: { firstSequence: number; firstProseSequence: number };
  /**
   * How much of its turn this row's WORDS are an account of.
   *
   * An assistant row accumulates across many `assistant.segment` events, so
   * unlike a prompt it can be held in part — and reconciliation has to be able
   * to tell a complete account of a row from a fragment of one WITHOUT
   * comparing text, which would be exactly the content join One History
   * Authority H3 forbids. Every writer knows the answer at the moment it
   * writes, so every writer says it here. See {@link DurableAccount}.
   */
  durableAccount?: DurableAccount;
  /**
   * This row is a runtime's WORK, not its speech — and it says which work.
   *
   * A provider-native transcript is mostly not conversation. Measured on this
   * operator's own Claude store (2026-08-29,
   * `backend/engine/tools/provider_api_inventory.py`), 92.7% of a session's
   * content blocks are `tool_use`, `tool_result` and `thinking`; the store also
   * carries `attachment`, `mode`, `ai-title` and six more record types. All of
   * it now reaches this door — before, 5.8% did — which makes "is this speech?"
   * a question the surface has to answer, rather than rendering ten thousand
   * tool calls as chat bubbles.
   *
   * Present exactly when the reader attributed the row to NO speaker: the
   * provider declared no role for it and no witnessed vocabulary claimed one.
   * Absent on every row somebody actually said. `kind` is the provider's own
   * word, never translated — `tool_use`, `thinking`, `fileChange`,
   * `childContext`, or a kind shipped after this file was written.
   */
  activity?: {
    kind: string;
    /** A short NAME the engine supplied — which tool ran, which server
     *  answered. A summary of {@link Turn.record}, and it used to be the whole
     *  of what this row carried. */
    label?: string;
  };
  /**
   * THE OWNER'S OWN RECORD for this row, verbatim, where the reader served
   * one — the native item as the runtime wrote it, or one committed event's
   * payload.
   *
   * It sits HERE, beside the row, rather than inside {@link activity}, because
   * it is not a property of being activity: a person's own message carries
   * attachments and a runtime's `userMessage` carries images, and both are
   * speech. Hanging the record off the activity envelope made "has a record"
   * mean "is not speech", which silently dropped every multimodal thing
   * anybody said.
   *
   * `unknown` on purpose: naming a shape here would make this file the ceiling
   * on what a runtime is allowed to have published.
   */
  record?: unknown;
};

/**
 * What a row's words are an account of — the fact `applyDurableWindow` reasons
 * with instead of the text.
 *
 * `window` is a closed range of durable per-session positions, inclusive at
 * both ends: these words are the fold of exactly these positions and of nothing
 * else. The ledger's sequence is the one number every device agrees on — it is
 * assigned where the fact was committed — so two doors that received the same
 * events in different orders after different disconnects reason about coverage
 * identically (`lib/delivery/session-transcript.ts`).
 *
 * `whole` is a wire that carried the ENTIRE turn saying so: this door's own
 * per-turn dispatch stream, and the voice socket's terminal. Such a row is
 * ahead of the ledger by construction, so no window may change its words.
 *
 * ABSENT is neither, and it means exactly "unknown": a row restored from the
 * browser cache, or projected before accounts were carried. The pre-existing
 * contract governs those — a bounded window may correct them, which is what
 * makes a reload cheap (H3).
 */
export type DurableAccount =
  | Readonly<{ kind: 'window'; from: number; through: number }>
  | Readonly<{ kind: 'whole' }>;

/** A wire that carried the entire turn. Shared so no writer spells it twice. */
export const WHOLE_TURN: DurableAccount = Object.freeze({ kind: 'whole' });


export type Transcript = {
  agentId: AgentEndpoint;
  turns: Turn[];
};

/**
 * One turn in a Board Meeting's single shared channel. Distinct from the
 * one-on-one {@link Turn} model: a meeting has one operator broadcasting to N
 * agents at once, and each agent's reply is a separate row labeled by endpoint.
 * `complete` flips when that agent's stream ends; `error` carries an honest
 * failure message when that one agent's stream fails (the others keep going).
 */
/**
 * One persisted council participant, as returned by Babel's `GET /councils/{id}`
 * and `POST /council/resume`. `conversation_id` is the REAL Hermes session id —
 * resuming re-seeds each agent's private memory from it. `instance` is the Babel
 * `/agents/<instance>` segment, used to map back to a roster {@link AgentReference}.
 */
export type CouncilParticipant = {
  instance: string;
  conversation_id: string;
  label?: string;
};

/** Full persisted council envelope (`GET /councils/{id}` / `POST /council/resume`). */
export type CouncilEnvelope = {
  id: string;
  created_at?: number | string | null;
  updated_at?: number | string | null;
  participants: CouncilParticipant[];
  /** The shared transcript in Babel's stored fold format (operator + participant lines). */
  transcript: string;
};

/**
 * The server-authoritative birth envelope (`POST /council/start`, ADR-0013). The
 * runtime mints `council_id` and one `new:*` conversation thread per participant;
 * the board adopts these instead of client-minting them.
 */
export type CouncilStartResponse = {
  council_id: string;
  title?: string | null;
  participants?: CouncilParticipant[];
  /** instance → per-(council, agent) conversation seed the server assigned. */
  conversation_ids?: Record<string, string>;
  transcript?: string;
};

/** One row in the saved-meetings lobby (`GET /councils`, newest first). */
export type CouncilSummary = {
  id: string;
  created_at?: number | string | null;
  updated_at?: number | string | null;
  participant_count: number;
  participants: string[];
  transcript_preview?: string;
  turn_count?: number;
};

/** Returned by `GET <endpoint>/voices` — fetched on drawer open. */
export type VoiceInfo = {
  id: string;
  label: string;
};

/**
 * Real-time status of a model row, surfaced by Babel's provider-probe loop.
 * The dot beside each row in the drawer is driven by this.
 */
export type ModelLiveness =
  | 'live'
  | 'rate_limited'
  | 'unauthorized'
  | 'down'
  | 'unknown'
  | 'uninstalled';

/** One row inside a provider group in the drawer's Model section. */
export type ProviderModel = {
  id: string;
  label: string;
  /** "claude" | "codex" | "hermes". Stable per provider. */
  provider: string;
  status: ModelLiveness;
  /** Optional human-readable why-this-isn't-live or sub-routing info. */
  message?: string;
  /** Device-disclosed rows only (`/inference/sources` exact-witness catalog):
   * the vendor's own words about the model, verbatim. */
  description?: string;
  /** Device-disclosed rows only: what a pointer id resolves to right now. */
  resolvedModel?: string;
  /** Device-disclosed rows only: the vendor's own default marker. */
  default?: boolean;
  /**
   * Device-disclosed rows only: THIS MODEL'S OWN EFFORT LADDER, and the rung
   * it runs at when nobody chose one — the vendor's words, the vendor's order.
   *
   * Per MODEL, not per provider: witnessed live on 2026-08-29, `gpt-5.6-sol`
   * advertises six rungs and defaults to `low` while `gpt-5.5` advertises four
   * and defaults to `medium`. Absent means the vendor advertised none, which
   * is an honest "no effort control here" — never a licence to show the fixed
   * Low/Medium/High ladder Fire used to author for itself.
   */
  defaultReasoningEffort?: string;
  supportedReasoningEfforts?: { effort: string; description?: string }[];
  /** Device-disclosed rows only: WHICH machine disclosed this row. The exact
   * witness is part of the fact — this is the machine a turn would reach. */
  disclosedBy?: string;
  /** Device-disclosed rows only: which vendor mechanism answered, and when.
   * Distinct from the source row's `observedAt` (the sign-in probe's clock). */
  catalogSource?: string;
  catalogObservedAt?: number;
  /** Exact provider report that authored this projected row. */
  providerReportId?: string;
  /**
   * Every capability AVENUE that disclosed this model (`portable`,
   * `device_native`). Internal reachability evidence for routing — never a
   * control. Portable and device are avenues, not separately authored inference
   * modes: a model appears once even when several can execute it, and the
   * router chooses how it runs (operator ruling, 2026-08-29).
   */
  avenues?: string[];
  /**
   * The avenue routing prefers when several are equally capable. Internal,
   * deliberately: ordinary people do not choose Portable versus Device, and no
   * surface renders this.
   */
  preferredAvenue?: string;
};

/** One provider group rendered in the Model section. */
export type ProviderInfo = {
  provider: string;
  label: string;
  /** The reasoning_mode this provider corresponds to. */
  reasoningMode: ReasoningMode;
  cliInstalled: boolean;
  cliAuthed: boolean;
  authHint?: string;
  lastCheckedIso?: string;
  latencyMs?: number;
  /** Provider-level note (e.g. subscription tier, current Hermes target). */
  message?: string;
  models: ProviderModel[];
};

/** Payload returned by `GET <endpoint>/models`. */
export type ProvidersSnapshot = {
  providers: ProviderInfo[];
};

/** PUT body for `PUT <endpoint>/settings`. Partial update — only changed fields. */
/** Where an inference authorization LIVES. Mirrors the engine's own vocabulary. */
/**
 * WHO HOLDS the credential a choice runs on.
 *
 * `portable` — Fire holds it. `device_native` — a vendor CLI signed in on one
 * named machine. `hermes_native` — the harness itself: Hermes authenticated the
 * provider from its OWN credential pool, Fire never sees the secret, and no
 * Fire ProviderReport is sealed for it (2026-09-03). Recording that third case
 * as either of the first two would claim a custody nobody holds.
 */
export type InferenceCustody = 'portable' | 'device_native' | 'hermes_native';

/**
 * The engine's capability snapshot, as a door reads it.
 *
 * `modelsDisclosed === false` means the witness provided NO catalog — silence.
 * It is not an empty catalog and it is not permission to show another witness's
 * rows. `modelsDisclosed === true` with an empty `offeredModels` is an explicit
 * empty catalog. Both states leave `allowsUnpinned` free to be true, because
 * turn readiness and model disclosure are independent facts.
 */
export type CapabilitySnapshotView = {
  /**
   * The ISSUED proof: this offer's content AND the freshness generation it was
   * issued from. Echoed verbatim on the settings PUT. Content equality alone
   * could not tell "the offer you were shown is still live" from "a different,
   * later offer happens to look the same".
   */
  snapshotId: string;
  /** WHOSE offer this is — the verified person, never an organization. */
  principalId: string;
  authorityId: string;
  custody: InferenceCustody;
  provider: string;
  runtimeId: string;
  deviceId?: string;
  reasoningMode?: string;
  turnReadiness: 'ready' | 'unavailable' | 'unknown';
  readinessReason?: string;
  modelsDisclosed: boolean;
  offeredModels: string[];
  modelsSource?: string;
  /** Exact provider report that authored this fresh offer. */
  providerReportId?: string;
  allowsUnpinned: boolean;
};

export type SettingsDraft = {
  label?: string;
  monogram?: string;
  /** Edited persona / SOUL prose. Authored in the owner's personal memory space,
   *  then projected into the runtime-canonical file. */
  persona?: string;
  /** Edited function domains (1–3, ordered). Sent through PUT /settings, which
   *  authors them onto the personal-space identity source (ADR-0043). `agentKind`
   *  is intentionally NOT here — it is birth-only and rejected by the engine. */
  functions?: AgentFunctionDomain[];
  voiceId?: string;
  /**
   * The exact model to pin, or `null` for the UNPINNED VENDOR DEFAULT — a real,
   * lawful choice for a ready runtime that disclosed no catalog (Chain 1 law 8),
   * and the ONLY choice in that state. `undefined` still means "not edited".
   */
  modelDefault?: string | null;
  /** WHICH authority the pin was authored against. `null` leaves it unpinned. */
  inferenceCustody?: InferenceCustody | null;
  /** Required for `device_native` custody, forbidden for `portable`. */
  inferenceDeviceId?: string | null;
  /** Exact provider report against which this choice was authored. */
  providerReportId?: string | null;
  /**
   * HERMES'S OWN PROVIDER SLUG for a Hermes pick — `openai-codex`, `anthropic`,
   * `copilot`, `moa`, or whatever else Hermes published (2026-09-03).
   *
   * REQUIRED, because a model id does not name a provider: Hermes publishes
   * `gpt-5.4` under BOTH `copilot` and `openai-codex` on the operator's own
   * machine, so a body carrying the model alone is genuinely ambiguous about
   * which credential the harness would spend.
   *
   * It replaces `providerReportId` for this family rather than joining it. A
   * Hermes provider is authenticated by Hermes, out of its own credential pool,
   * so there is no Fire ProviderReport to name — and inventing one is the
   * second provider authority this cut exists to delete.
   */
  hermesProvider?: string;
  /**
   * The `capabilitySnapshotId` this draft's offer came from, echoed back so the
   * engine can refuse a write judged against a world the person never saw. Not
   * a gate: omitting it still gets offer == acceptance, because both sides
   * project the same snapshot.
   */
  capabilitySnapshotId?: string;
  effort?: Effort;
  mcpToggles?: Record<string, boolean>;
  toolToggles?: Record<string, boolean>;
  permissionMode?: PermissionMode;
  reasoningMode?: ReasoningMode;
  /** Hermes profile to activate (hermes_local only). */
  hermesProfile?: string;
  /** How much of the system the agent may act on — universal, editable after
   *  birth (ADR-0043 birth ≡ edit). */
  dispatchScope?: DispatchScope;
  /** Promote a staged portrait onto an ALREADY-BORN agent: the opaque draft id
   *  from POST /api/agents/avatar/(generate|upload). The engine accepts it,
   *  uploads the immutable bytes, and authors the winning avatar_image. Birth
   *  carries the same id in its own body; this is the edit-side door (ADR-0043). */
  avatarDraftId?: string;
};

const MEDIA_TAG_RE = /MEDIA:\s*\S+/g;

/**
 * Strip Hermes display directives from agent text before rendering: `MEDIA:<path>`
 * media tags and the `[[audio_as_voice]]` marker. The media itself arrives
 * separately as a typed artifact (see Turn.artifacts), so the raw tag must not
 * show as conversation. Mirrors Hermes' own gateway/desktop stripping.
 */
/**
 * THE IDENTITY AN OCCURRENCE ROW MERGES ON, or `null` for prose.
 *
 * Stated once because two merge owners need it and a second copy would be a
 * second opinion. Both of them — the cached-transcript reconciliation and the
 * durable-window merge — keyed a row by its turn and its lane, which was unique
 * while a turn produced at most one row per speaker. Serving every committed
 * occurrence ended that: a turn now yields its reply and each piece of work the
 * runtime did, all in the same turn and the same lane.
 *
 * An occurrence needs no such fallback. It has the identity of the thing that
 * happened — the committed `eventId`, or the native item `id` the runtime
 * minted — which is globally unique, stable across reads, and the same on every
 * device. Prose has none of its own, so prose keeps the lane rule.
 */
export function occurrenceKey(turn: Turn): string | null {
  return turn.activity ? (turn.eventId ?? turn.id) : null;
}

export function stripAgentMarkers(text: string): string {
  if (!text.includes('MEDIA:') && !text.includes('[[audio_as_voice]]')) return text;
  return text
    .replace(MEDIA_TAG_RE, '')
    .replace(/\[\[audio_as_voice\]\]/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trimEnd();
}

export function formatAgentState(state: AgentState): string {
  switch (state.kind) {
    case 'live':
      return `LIVE · ${state.intent.toUpperCase()}`;
    case 'hold':
      return `HOLD · ${state.reason.toUpperCase()}`;
    case 'monitor':
      return 'MONITOR ONLY';
    case 'armed':
      return 'ARMED';
  }
}

export function speakerLabel(
  speaker: Speaker,
  profileById: Map<AgentEndpoint, AgentProfile | null>
): string {
  if (speaker === 'operator') return 'OPERATOR';
  return profileById.get(speaker.endpoint)?.label.toUpperCase() ?? speaker.endpoint;
}

export function agentDisplayLabel(view: AgentView): string {
  return view.profile?.label ?? view.label ?? view.name ?? '— loading —';
}

export function agentMonogram(view: AgentView): string {
  return view.profile?.monogram ?? view.monogram ?? '··';
}

// FIRE OWNS NO PERMISSION VOCABULARY (ADR-0147 §7). The four-entry table that
// lived here — Claude's words with Fire's hints, shown to Codex and Hermes
// alike — is gone. Each agent's `profile.permissionModes` carries its own
// runtime's modes, in that runtime's words; `/api/permission-modes` carries
// every family's for a surface that has not chosen one yet.

/** The family a birth draft's kind runs on, for the ceremony's picker: an
 *  Expert is Hermes; a Concierge runs the Babel default brain (`claude_cli`). */
export function permissionFamilyForKind(kind: AgentKind | undefined): string {
  return kind === 'expert' ? 'hermes' : 'claude';
}

/**
 * FIRE OWNS NO EFFORT VOCABULARY — and this list is the one that has to go
 * (operator ruling, 2026-08-29). It is not superseded yet, and saying so here
 * is the point: it is still the live control, and pretending otherwise in a
 * comment while it renders is how stale prose recruits the next worker.
 *
 * `low` / `medium` / `high` are Fire's words with Fire's hints. Neither the
 * ids nor the meanings are reported by any runtime — a choice made in this
 * vocabulary carries no semantic meaning for the runtime that receives it, and
 * it carries none at all across two different runtimes. The adapter flow the
 * ruling names is:
 *
 *     selected runtime reports controls
 *     → adapter transports them faithfully
 *     → Fire renders them
 *     → person chooses
 *     → Fire returns the exact value to that runtime
 *
 * WHAT RETIRING THIS ACTUALLY NEEDS, so the next worker does not discover it
 * halfway: a control-set field on the provider report (nothing carries one
 * today), a producer per runtime that transports whatever that runtime states
 * — Codex's reasoning controls under its own identifiers, Claude's under
 * Claude's, and nothing at all for a runtime that reports none — and a picker
 * section that renders the transported set rather than this constant. Removing
 * the constant before that transport exists would delete a working, persisted
 * affordance and replace it with nothing, which is amputation rather than
 * correction. The generic picker owns layout and interaction; the runtime owns
 * the semantics.
 */
/**
 * RETIRED: `EFFORT_OPTIONS` (2026-08-29) — a hard-coded Low/Medium/High ladder
 * with hand-written hints, offered beside a provider's own models as though it
 * were equally real. No provider published those words, and against the
 * operator's live Codex the list was wrong three ways at once: it omitted
 * `xhigh`/`max`/`ultra`, it was identical for every model when the real ladders
 * differ per model, and its `medium` default disagreed with `gpt-5.6-sol`,
 * which defaults to `low`.
 *
 * The replacement is `usecases/settings/runtimeControls.runtimeEffortControl`,
 * which reads `ProviderModel.supportedReasoningEfforts` — the rungs the model
 * itself advertised — and returns null when it advertised none.
 */

export const DISPATCH_SCOPE_OPTIONS: { id: DispatchScope; label: string; hint: string }[] = [
  { id: 'full', label: 'Full', hint: 'Can act on the system — dispatch and make changes.' },
  { id: 'read_only', label: 'Read-only', hint: 'May look and report, but not change anything.' },
  { id: 'none', label: 'Converse only', hint: 'Talks with you; takes no actions on the system.' },
];

/** The pickable function domains, in canonical order, with human labels for the
 *  editor's Functions control. An agent carries 1–3 of these, ranked. */
export const AGENT_FUNCTION_OPTIONS: { id: AgentFunctionDomain; label: string }[] = [
  { id: 'strategy', label: 'Strategy' },
  { id: 'tactics', label: 'Tactics' },
  { id: 'design', label: 'Design' },
  { id: 'copywriting', label: 'Copywriting' },
  { id: 'production', label: 'Production' },
  { id: 'distribution', label: 'Distribution' },
  { id: 'evaluation', label: 'Evaluation' },
];

/** Max function domains an agent may carry (contract bound: 1–3). */
export const AGENT_FUNCTIONS_MAX = 3;
