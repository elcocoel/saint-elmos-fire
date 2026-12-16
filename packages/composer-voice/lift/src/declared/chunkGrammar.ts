// chunkGrammar.ts
// T1 · the door-neutral classification of Fire's complete turn-stream union.
// This is a LIVE-BOUNDARY twin (ADR-0030 §5), not declaration vocabulary.

/** One offered answer on an ask field. Mirrors `AskFieldOption` on the wire. */
export type AskFieldOption = { value: string; label: string; detail?: string };

/**
 * One atomic thing a runtime is waiting for. Mirrors `AskField` on the wire.
 *
 * `id` is host-minted and immutable — the runtime's own key for the same thing
 * (Claude wants the exact question text; Codex wants its question id) stays
 * engine-side, because a door that learned a provider's key would be a door
 * with runtime knowledge in it.
 */
export type AskField = {
  id: string;
  label: string;
  input: "text" | "secret" | "choice" | "multi_choice" | "confirm";
  detail?: string;
  options?: AskFieldOption[];
  allowFreeText?: boolean;
  optional?: boolean;
};

export type ChunkRoute =
  | "transcript"
  | "audio"
  | "session"
  | "activity"
  | "artifact"
  | "prompt"
  | "error"
  | "terminal"
  | "council"
  | "identity"
  | "runtime";

export const CHUNK_GRAMMAR = {
  text: { route: "transcript", required: ["delta"] },
  audio: { route: "audio", required: ["data"] },
  session: { route: "session", required: ["sessionId"] },
  route: { route: "runtime", required: ["phase", "routeId", "provider", "model"] },
  progress: { route: "activity", required: ["description"] },
  notice: { route: "activity", required: ["text"] },
  thought: { route: "activity", required: ["delta"] },
  tool: { route: "activity", required: [] },
  plan: { route: "activity", required: [] },
  subagent: { route: "activity", required: ["phase"] },
  usage: { route: "activity", required: [] },
  image: { route: "artifact", required: ["data|uri"] },
  diff: { route: "artifact", required: ["path", "newText"] },
  terminal: { route: "artifact", required: ["output"] },
  file: { route: "artifact", required: ["uri"] },
  error: { route: "error", required: [] },
  card: { route: "activity", required: ["tag", "payload"] },
  capability: { route: "runtime", required: ["requestId", "interactionClass", "tool", "resourceId"] },
  consent: { route: "prompt", required: ["requestId"] },
  ask: { route: "prompt", required: ["requestId", "kind"] },
  raw: { route: "activity", required: [] },
  done: { route: "terminal", required: [] },
  council_done: { route: "council", required: [] },
  beat_order: { route: "council", required: [] },
  speaker_state: { route: "council", required: ["phase"] },
  identity: { route: "identity", required: ["profile"] },
} as const satisfies Record<string, { route: ChunkRoute; required: readonly string[] }>;

export type ChunkType = keyof typeof CHUNK_GRAMMAR;

export interface ChunkClassification {
  type: ChunkType;
  route: ChunkRoute;
  required: readonly string[];
}

export type NativeEventEnvelope = {
  source: string;
  type: string;
  payload: unknown;
};

export type LifecycleEnvelope = {
  phase: string;
  terminal: boolean;
  requiresAction: boolean;
};

/**
 * The receipt of the canonical event that COMMITTED this chunk, carried beside
 * the provider-neutral chunk rather than folded into it (return-circuit A3).
 *
 * `turn_execution.published_chunk` reads every member off the persisted
 * `DurableSessionEvent` after the appender commits it. None is derived from the
 * chunk, and a door may not derive one either: re-deciding `eventKind` from
 * `chunk.type` / `tool.phase` / `done.reason` would be the canonical appender's
 * `chunk_event_kind` written a second time, which is the duplicated semantic
 * authorship this program removes.
 *
 * Members are individually optional because a chunk the appender refused to make
 * durable (the tool lane, when the payload cannot reduce to a bounded receipt)
 * still reaches the transport. Absent means "not committed / not carried", never
 * "this fact has none".
 */
type WithEnvelope = {
  speaker?: string;
  native?: NativeEventEnvelope;
  lifecycle?: LifecycleEnvelope;
  eventId?: string;
  turnId?: string;
  eventSequence?: number;
  /** The committed event's canonical kind, verbatim from the durable vocabulary. */
  eventKind?: string;
  /**
   * The canonical SESSION the event was committed to.
   *
   * Deliberately not `sessionId`: that key is the `session` lane's own payload
   * field — the id a door re-keys its placeholder from — and an envelope member
   * sharing the name would overwrite it wherever the envelope is spread last.
   */
  eventSessionId?: string;
  /** When the ledger committed it. The ledger's clock, never the door's. */
  committedAt?: string;
  /**
   * The assembled message this text/thought delta belongs to, and where the
   * delta starts inside it. Live deltas are published before anything is
   * stored; the message is stored once, whole, under the same `segmentId` at
   * offset 0. A reader that already displayed a range skips it on replay, so a
   * reconnect never repeats words (Emergency quest, fix 2).
   */
  segmentId?: string;
  segmentOffset?: number;
};

export type InferenceRouteEvent = {
  type: "route";
  phase: "ready" | "first_output" | "terminal";
  requestId: string;
  correlationId: string;
  requestedIntent: {
    kind: "auto" | "guidance" | "explicit";
    provider?: string;
    model?: string;
  };
  routeId: string;
  provider: string;
  model: string;
  /** The model the prepared Agent turn carried (`null` = nothing pinned). Absent on a lane that prepares no Agent turn. */
  requestedModel?: string | null;
  /** The exact effort rung the executor sent (`null` = none pinned, nothing sent). */
  requestedEffort?: string | null;
  /**
   * The Agent's one current inference choice as it governed this turn — the
   * record's revision and the exact ProviderReport it was authored against,
   * with its provenance and values (2026-09-03). Carried verbatim from the
   * engine's route frame; a door renders it as the receipt, never as a choice.
   */
  authoredChoice?: {
    revisionId: string;
    providerReportId?: string | null;
    provider: string;
    runtimeId: string;
    custody: string;
    deviceId: string | null;
    model: string | null;
    effort: string | null;
  };
  selectionReason: string;
  policyProvenance: string[];
  authorizedFallbacks: { provider: string; model: string }[];
  routeResolutionMs: number;
  nativeOpenMs: number;
  elapsedMs: number;
  terminal?: "completed" | "failed" | "cancelled";
  failure?: { code: string; message: string };
};

/** The typed materialized union consumed by the web live boundary. T1 owns this
 * shape; door-local AgentChunk/ChatChunk names are aliases, never hand-kept copies. */
export type BoundaryChatChunk = WithEnvelope & (
  | { type: "text"; delta: string }
  | { type: "audio"; mimeType: string; data: string }
  | { type: "session"; sessionId: string }
  | InferenceRouteEvent
  | { type: "progress"; description: string }
  | { type: "notice"; level: "info" | "warn"; code?: string; text: string }
  | { type: "thought"; delta: string }
  | {
      type: "tool"; phase: "start" | "progress" | "complete"; id: string;
      title?: string; status?: string; kind?: string; path?: string; context?: string;
      argsText?: string; resultText?: string; summary?: string; durationS?: number; diffText?: string;
    }
  | { type: "plan"; entries: { text: string; status: string }[] }
  | {
      type: "subagent"; phase: string; id?: string; parentId?: string; depth?: number;
      goal?: string; model?: string; taskIndex?: number; taskCount?: number; toolName?: string;
      text?: string; status?: string; summary?: string; durationS?: number; inputTokens?: number;
      outputTokens?: number; costUsd?: number; filesRead?: string[]; filesWritten?: string[];
    }
  | {
      // THE RUNTIME'S OWN NUMBERS, under the runtime's own names. `inputTokens`
      // carried Fire's `input + cache` sum until 2026-09-19, so a figure this
      // repository computed read as the provider's own tally.
      type: "usage"; inputTokens?: number; cachedInputTokens?: number;
      cacheCreationInputTokens?: number; outputTokens?: number; totalTokens?: number;
      contextWindowTokens?: number; costUsd?: number;
      // Computed by an adapter, named so no reader mistakes one for the other.
      // `totalTokens` is absent where a runtime publishes no total of its own;
      // `totalTokensComputed` is the adapter's sum of the numbers it did.
      inputTokensWithCache?: number; totalTokensComputed?: number;
      contextUsedTokens?: number;
    }
  | {
      type: "image"; mimeType: string; data?: string; uri?: string; alt?: string; name?: string;
      path?: string; size?: number; toolId?: string;
    }
  | { type: "diff"; path: string; oldText?: string; newText: string; toolId?: string }
  | { type: "terminal"; output: string; exitCode?: number; truncated?: boolean; toolId?: string }
  | { type: "file"; uri: string; name?: string; path?: string; mimeType?: string; size?: number; title?: string; toolId?: string }
  | {
      type: "error"; message: string; code?: string; retryable?: boolean;
      requestId?: string; correlationId?: string;
    }
  | { type: "card"; tag: string; payload: string }
  | {
      type: "capability"; requestId: string; interactionClass: string;
      tool: string; resourceId: string; args?: Record<string, unknown>; instance?: string;
    }
  | {
      type: "consent"; requestId: string; command: string; description: string;
      // The decisions THIS native request offers, in the runtime's own words
      // (2026-09-07): Codex's MCP approval offers "Allow / Allow for this
      // session / Always allow / Cancel" only as its `_meta.persist` allows;
      // a Hermes approval offers exactly its `choices`; Claude's prompt-tool
      // wire offers Yes / No. `value` is the consent vocabulary the answer
      // route already speaks. Absent = a pre-contract producer; the card
      // keeps its three fixed buttons.
      options?: AskFieldOption[];
    }
  | {
      type: "ask"; kind: "clarify" | "sudo" | "secret"; requestId: string; prompt: string;
      choices?: string[]; masked?: boolean; meta?: string;
      // The interaction contract. One ask carries N fields, so a runtime that
      // asks three questions is not flattened to its first, and a field marked
      // secret is masked because it said so rather than because the whole card
      // was one of three legacy kinds. `kind`/`prompt`/`choices`/`masked` remain
      // the FIRST field's projection, so a surface that has not learned `fields`
      // renders and answers exactly as it did before.
      title?: string; detail?: string; interactionClass?: string; runtime?: string;
      fields?: AskField[];
    }
  | { type: "raw"; method: string; payload: unknown; marker?: { kind: "malformed" | "unknown" | "missingRequired"; label: string } }
  | {
      type: "done";
      reason?: "complete" | "cancelled" | "error";
      /** The executor showed this ending but the authority has not acknowledged it:
       * it is kept on the executor's machine and replayed at the conversation's next
       * admission. Never present on a `done` that carries a committed receipt. */
      pendingShared?: true;
    }
  | { type: "council_done"; spoke: string[]; passed: string[]; errors: Record<string, string> }
  | { type: "beat_order"; sequence: string[] }
  | { type: "speaker_state"; phase: "reading" | "passed" | "speaking" }
  | { type: "identity"; profile: string; agentName: string; accentIntent: "warm" | "cool" | "crimson" | "neutral"; responseLabel?: string; toolPrefix?: string }
);

export function chunkGrammar(rawType: unknown): ChunkClassification | null {
  if (typeof rawType !== "string" || !(rawType in CHUNK_GRAMMAR)) return null;
  const type = rawType as ChunkType;
  const grammar = CHUNK_GRAMMAR[type];
  return { type, route: grammar.route, required: grammar.required };
}
