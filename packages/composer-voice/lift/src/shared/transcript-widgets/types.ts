export type ToolActivity = {
  kind?: string;
  title?: string;
  path?: string;
  status?: string;
  phase?: "start" | "progress" | "complete";
  context?: string;
  summary?: string;
  durationS?: number;
};

export type SubagentNode = {
  id: string;
  parentId?: string;
  depth?: number;
  goal?: string;
  model?: string;
  taskIndex?: number;
  taskCount?: number;
  phase: string;
  lastText?: string;
  toolName?: string;
  status?: string;
  summary?: string;
  durationS?: number;
  inputTokens?: number;
  outputTokens?: number;
  costUsd?: number;
  filesRead?: string[];
  filesWritten?: string[];
};

export type TranscriptActivityState = {
  turnId?: string;
  activity: { thought?: string; tool?: ToolActivity } | null;
  progress: string | null;
  thoughtLog: string;
  plan: { text: string; status: string }[] | null;
  usage: {
    /** The runtime's own numbers, under the runtime's own names. */
    inputTokens?: number;
    cachedInputTokens?: number;
    cacheCreationInputTokens?: number;
    outputTokens?: number;
    totalTokens?: number;
    contextWindowTokens?: number;
    costUsd?: number;
    /** Computed by an adapter from the numbers above, named so a reader can
     *  tell whose figure is whose. `totalTokens` is simply absent where a
     *  runtime publishes no total of its own. */
    inputTokensWithCache?: number;
    totalTokensComputed?: number;
    contextUsedTokens?: number;
  } | null;
  subagents: SubagentNode[];
  notices: { level: "info" | "warn"; code?: string; text: string }[];
  /** Native events Fire does not model — carried whole, never reduced to a name. */
  unmapped: { method: string; payload?: unknown }[];
  terminalReason: "complete" | "cancelled" | "error" | null;
  identity: {
    profile: string;
    agentName: string;
    accentIntent: "warm" | "cool" | "crimson" | "neutral";
    responseLabel?: string;
    toolPrefix?: string;
  } | null;
};

/** Compatibility name used only to keep the hoisted renderer body byte-equal. */
export type SessionRuntimeState = TranscriptActivityState;

export type AgentEndpoint = string;

export type AgentProfile = {
  id: string;
  label: string;
  monogram: string;
};

export type AgentView = {
  endpoint: AgentEndpoint;
  name?: string;
  label?: string;
  profile: AgentProfile | null;
};

export type Artifact =
  | { kind: "image"; mimeType: string; data?: string; uri?: string; alt?: string; name?: string; path?: string; size?: number }
  | { kind: "diff"; path: string; oldText?: string; newText: string }
  | { kind: "terminal"; output: string; exitCode?: number; truncated?: boolean }
  | { kind: "file"; uri: string; name?: string; path?: string; mimeType?: string; size?: number; title?: string };

/**
 * ONE turn, in a conversation of any size.
 *
 * `speaker` has always been per-TURN rather than per-pane, which is why this
 * type needed no widening to carry a room: a 1:1 conversation is the case
 * where every agent turn happens to name the same endpoint. The second type
 * that used to sit here — `BoardMeetingTurn`, `{kind: 'operator' | 'agent'}` —
 * was isomorphic to this one, and having both is what let a room grow a second
 * transcript beside the conversation's instead of being rendered by it.
 */
/**
 * A failure of THIS DOOR's own transport, in the door's own words — never a
 * runtime refusal. `dispatch_rejected` is the door's `/api/chat` hop answering
 * non-OK (the words never reached the runtime); `dispatch_unanswered` is a
 * completed dispatch no receipt ever named; `socket_closed` is the wire
 * carrying the answer going away.
 */
export type DoorTransportFailure = {
  kind: "dispatch_rejected" | "dispatch_unanswered" | "socket_closed";
  status?: number;
  detail?: string;
};

export type Turn = {
  /** Existing source turn identity; activity grouping never guesses it. */
  turnId?: string;
  /** The native record supplied by the reader, including records on speech. */
  record?: unknown;
  runtime?: SessionRuntimeState;
  id: string;
  /** Canonical turn identity that owns retained speech. Distinct from a row's
   * projection/event id on surfaces such as Project Rooms. */
  speechTurnId?: string;
  speaker: "operator" | { endpoint: AgentEndpoint };
  content: string;
  createdAt: string;
  /** How the turn was authored. Absent where the source does not record it. */
  source?: "text" | "voice";
  complete?: boolean;
  /**
   * Set only on a non-completed assistant turn recovered from the durable
   * event stream (ADR-0078 Slice 8) — an honest marker, never inferred.
   *
   * `unconfirmed` is the OPERATOR-row member, and the one state here that
   * describes a DOOR rather than the backend: words dispatched whose admission
   * was never witnessed. The engine may have admitted them, so `failed` would
   * be a verdict nothing witnessed.
   */
  state?: "failed" | "interrupted" | "streaming" | "unconfirmed";
  /**
   * This row is a runtime's WORK, not its speech — and it says which work.
   *
   * A provider-native transcript is mostly not conversation. Measured on one
   * real Claude store (2026-08-29,
   * `backend/engine/tools/provider_api_inventory.py`), 92.7% of a session's
   * content blocks are `tool_use`, `tool_result` and `thinking`. All of it now
   * reaches a door — before, 5.8% did — so "is this speech?" became a question
   * a renderer must be able to answer rather than rendering ten thousand tool
   * calls as chat bubbles.
   *
   * Present exactly when the reader attributed the row to NO speaker. `kind` is
   * the provider's own word, never translated, so a kind shipped after this
   * file was written renders exactly as well as one named in it. Mirrors
   * `@/lib/domain/types` in the Fire door.
   */
  activity?: {
    kind: string;
    /** The supplied label; the complete native record is carried by record. */
    label?: string;
  };
  /**
   * WHY this door could not witness the admission — the DOOR's own typed
   * vocabulary, deliberately separate from `error`, which carries what a
   * RUNTIME called a failure. Mirrors `@/lib/domain/types` in the Fire door;
   * this package holds the widget-facing half of the same shape.
   */
  unwitnessed?: DoorTransportFailure;
  /**
   * What went wrong, where the source has WORDS for it. `state: "failed"` says
   * a turn failed; this says what the runtime called it. A surface that has
   * only the former shows only the former — it never invents a sentence.
   */
  error?: string;
  artifacts?: Artifact[];
};

export function agentDisplayLabel(view: AgentView): string {
  return view.profile?.label ?? view.label ?? view.name ?? '— loading —';
}

const MEDIA_TAG_RE = /MEDIA:\s*\S+/g;

export function stripAgentMarkers(text: string): string {
  if (!text.includes('MEDIA:') && !text.includes('[[audio_as_voice]]')) return text;
  return text
    .replace(MEDIA_TAG_RE, '')
    .replace(/\[\[audio_as_voice\]\]/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trimEnd();
}
