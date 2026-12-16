// chunkDecode.ts
// T2 · one total decoder for the 24-lane grammar. R11 is structural here:
// every input returns exactly one decoded chunk. Malformed, unknown, and known-
// but-incomplete events become named raw markers; this function never returns null.

import { accentIntent } from "./accentIntent";
import {
  chunkGrammar,
  type AskField,
  type AskFieldOption,
  type BoundaryChatChunk,
  type ChunkType,
  type LifecycleEnvelope,
  type NativeEventEnvelope,
} from "./chunkGrammar";

export type ChunkMarkerKind = "malformed" | "unknown" | "missingRequired";

export interface ChunkMarker {
  kind: ChunkMarkerKind;
  label: string;
}

export interface DecodedChunk {
  type: ChunkType;
  speaker?: string;
  native?: NativeEventEnvelope;
  lifecycle?: LifecycleEnvelope;
  eventId?: string;
  turnId?: string;
  eventSequence?: number;
  /** The committed event's canonical kind, transported verbatim (A3). */
  eventKind?: string;
  /** The canonical session the event was committed to (A3). */
  eventSessionId?: string;
  /** When the ledger committed it (A3). */
  committedAt?: string;
  /** The assembled message a text/thought delta belongs to, and its offset in it. */
  segmentId?: string;
  segmentOffset?: number;
  fields: Record<string, unknown>;
  marker?: ChunkMarker;
}

const object = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
const string = (value: unknown): string | undefined =>
  typeof value === "string" ? value : undefined;
const number = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined;
const integer = (value: unknown): number | undefined => {
  const n = number(value);
  return n !== undefined && Number.isInteger(n) ? n : undefined;
};
const strings = (value: unknown): string[] | undefined =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : undefined;
const stringMap = (value: unknown): Record<string, string> => {
  const source = object(value);
  if (!source) return {};
  return Object.fromEntries(
    Object.entries(source).filter((entry): entry is [string, string] => typeof entry[1] === "string"),
  );
};

function compact(entries: [string, unknown][]): Record<string, unknown> {
  return Object.fromEntries(entries.filter(([, value]) => value !== undefined));
}

/** `AskFieldOption[]` verbatim: every entry with a string `value` and `label`. */
const askOptions = (value: unknown): AskFieldOption[] | undefined => {
  if (!Array.isArray(value)) return undefined;
  const options = value.flatMap((entry) => {
    const option = object(entry);
    const optionValue = string(option?.value);
    const label = string(option?.label);
    if (optionValue === undefined || label === undefined) return [];
    const detail = string(option?.detail);
    return [{ value: optionValue, label, ...(detail !== undefined ? { detail } : {}) }];
  });
  return options.length > 0 ? options : undefined;
};

/**
 * `AskField[]` verbatim (2026-09-07). This decoder used to keep only the
 * FIRST field's projection (`prompt`/`choices`/`masked`) and drop `fields`,
 * `title`, `detail`, `interactionClass` and `runtime` on the floor — so the
 * card synthesised one field it called `answer`, posted `values: {answer}`,
 * and the engine, which had minted `value`, discarded it. `input` is carried
 * as the OPEN string the contract declares; narrowing to what a card can
 * render is the door's job (`readOperatorAskFields`), not the decoder's.
 */
const askFields = (value: unknown): AskField[] | undefined => {
  if (!Array.isArray(value)) return undefined;
  const fields = value.flatMap((entry) => {
    const field = object(entry);
    const id = string(field?.id);
    const label = string(field?.label);
    const input = string(field?.input);
    if (id === undefined || label === undefined || input === undefined) return [];
    const detail = string(field?.detail);
    const options = askOptions(field?.options);
    return [{
      id,
      label,
      input: input as AskField["input"],
      ...(detail !== undefined ? { detail } : {}),
      ...(options !== undefined ? { options } : {}),
      ...(field?.allowFreeText === false ? { allowFreeText: false } : {}),
      ...(field?.optional === true ? { optional: true } : {}),
    }];
  });
  return fields;
};

function rawMarker(
  method: string,
  payload: unknown,
  kind: ChunkMarkerKind,
  label: string,
  speaker?: string,
): DecodedChunk {
  return {
    type: "raw",
    ...(speaker ? { speaker } : {}),
    fields: { method, payload: payload ?? null },
    marker: { kind, label },
  };
}

function incomplete(type: ChunkType, payload: unknown, speaker?: string): DecodedChunk {
  return rawMarker(
    type,
    payload,
    "missingRequired",
    `Incomplete ${type.replaceAll("_", " ")} event`,
    speaker,
  );
}

/** Decode either a raw JSON payload line or an already-parsed JSON value. */
export function chunkDecode(input: unknown): DecodedChunk {
  let value = input;
  if (typeof input === "string") {
    try {
      value = JSON.parse(input);
    } catch {
      return rawMarker(
        "_decoder.malformed-json",
        input,
        "malformed",
        "Malformed event",
      );
    }
  }

  const payload = object(value);
  if (!payload) {
    return rawMarker("_decoder.non-object", value, "malformed", "Malformed event");
  }

  const speaker = string(payload.speaker) || undefined;
  const nativeRecord = object(payload.native);
  const nativeEnvelope: NativeEventEnvelope | undefined =
    nativeRecord && string(nativeRecord.source) && string(nativeRecord.type)
      ? {
          source: string(nativeRecord.source)!,
          type: string(nativeRecord.type)!,
          payload: nativeRecord.payload ?? null,
        }
      : undefined;
  const lifecycleRecord = object(payload.lifecycle);
  const lifecycleEnvelope: LifecycleEnvelope | undefined =
    lifecycleRecord && string(lifecycleRecord.phase)
      ? {
          phase: string(lifecycleRecord.phase)!,
          terminal: lifecycleRecord.terminal === true,
          requiresAction: lifecycleRecord.requiresAction === true,
        }
      : undefined;
  const eventId = string(payload.eventId) || undefined;
  const turnId = string(payload.turnId) || undefined;
  const eventSequence = integer(payload.eventSequence) ?? integer(payload.sequence);
  // The rest of the committed-event receipt (A3). Transported verbatim, with no
  // fallback and no derivation: an absent member is a member the producer did
  // not commit, and guessing one here would put the appender's vocabulary
  // decision in the decoder.
  const eventKind = string(payload.eventKind) || undefined;
  const eventSessionId = string(payload.eventSessionId) || undefined;
  const committedAt = string(payload.committedAt) || undefined;
  const segmentId = string(payload.segmentId) || undefined;
  const segmentOffset = segmentId ? integer(payload.segmentOffset) : undefined;
  const rawType = string(payload.type);
  if (!rawType) {
    return rawMarker("_decoder.no-type", payload, "malformed", "Malformed event", speaker);
  }
  const grammar = chunkGrammar(rawType);
  if (!grammar) {
    return rawMarker(rawType, payload, "unknown", "Unrecognized event", speaker);
  }
  const type = grammar.type;
  const decoded = (fields: Record<string, unknown>): DecodedChunk => ({
    type,
    ...(speaker ? { speaker } : {}),
    ...(nativeEnvelope ? { native: nativeEnvelope } : {}),
    ...(lifecycleEnvelope ? { lifecycle: lifecycleEnvelope } : {}),
    ...(eventId ? { eventId } : {}),
    ...(turnId ? { turnId } : {}),
    ...(eventSequence !== undefined ? { eventSequence } : {}),
    ...(eventKind ? { eventKind } : {}),
    ...(eventSessionId ? { eventSessionId } : {}),
    ...(committedAt ? { committedAt } : {}),
    ...(segmentId ? { segmentId } : {}),
    ...(segmentOffset !== undefined ? { segmentOffset } : {}),
    fields,
  });

  switch (type) {
    case "text": {
      const delta = string(payload.delta);
      return delta === undefined ? incomplete(type, payload, speaker) : decoded({ delta });
    }
    case "audio": {
      const data = string(payload.data);
      if (data === undefined) return incomplete(type, payload, speaker);
      return decoded({ mimeType: string(payload.mimeType) ?? string(payload.mime) ?? "audio/wav", data });
    }
    case "session": {
      const sessionId = string(payload.sessionId);
      return !sessionId ? incomplete(type, payload, speaker) : decoded({ sessionId });
    }
    case "route": {
      const phase = payload.phase === "ready"
        || payload.phase === "first_output"
        || payload.phase === "terminal"
        ? payload.phase
        : undefined;
      const routeId = string(payload.routeId);
      const provider = string(payload.provider);
      const model = string(payload.model);
      if (!phase || !routeId || !provider || !model) {
        return incomplete(type, payload, speaker);
      }
      const intent = object(payload.requestedIntent);
      const intentKind = intent?.kind === "explicit" || intent?.kind === "guidance"
        ? intent.kind
        : "auto";
      const fallbacks = Array.isArray(payload.authorizedFallbacks)
        ? payload.authorizedFallbacks.flatMap((value) => {
            const fallback = object(value);
            const fallbackProvider = string(fallback?.provider);
            const fallbackModel = string(fallback?.model);
            return fallbackProvider && fallbackModel
              ? [{ provider: fallbackProvider, model: fallbackModel }]
              : [];
          })
        : [];
      const failure = object(payload.failure);
      // THE AGENT-CHOICE HALF OF THE RECEIPT (2026-09-03). `requestedModel` /
      // `requestedEffort` are present (possibly null) only when the engine
      // prepared an Agent turn; `authoredChoice` only when a record governed
      // it. A frame that carries none of them decodes exactly as before.
      const choice = object(payload.authoredChoice);
      const choiceRevision = string(choice?.revisionId);
      const authoredChoice = choice && choiceRevision
        ? {
            revisionId: choiceRevision,
            providerReportId: string(choice.providerReportId) ?? null,
            provider: string(choice.provider) ?? "",
            runtimeId: string(choice.runtimeId) ?? "",
            custody: string(choice.custody) ?? "",
            deviceId: string(choice.deviceId) ?? null,
            model: string(choice.model) ?? null,
            effort: string(choice.effort) ?? null,
          }
        : undefined;
      return decoded(compact([
        ["phase", phase],
        ["requestId", string(payload.requestId) ?? ""],
        ["correlationId", string(payload.correlationId) ?? ""],
        ["requestedIntent", compact([
          ["kind", intentKind],
          ["provider", string(intent?.provider)],
          ["model", string(intent?.model)],
        ])],
        ["routeId", routeId],
        ["provider", provider],
        ["model", model],
        ["requestedModel", "requestedModel" in payload ? string(payload.requestedModel) ?? null : undefined],
        ["requestedEffort", "requestedEffort" in payload ? string(payload.requestedEffort) ?? null : undefined],
        ["authoredChoice", authoredChoice],
        ["selectionReason", string(payload.selectionReason) ?? ""],
        ["policyProvenance", strings(payload.policyProvenance) ?? []],
        ["authorizedFallbacks", fallbacks],
        ["routeResolutionMs", number(payload.routeResolutionMs) ?? 0],
        ["nativeOpenMs", number(payload.nativeOpenMs) ?? 0],
        ["elapsedMs", number(payload.elapsedMs) ?? 0],
        ["terminal", payload.terminal === "failed" || payload.terminal === "cancelled"
          ? payload.terminal
          : payload.terminal === "completed" ? "completed" : undefined],
        ["failure", failure && string(failure.code) && string(failure.message)
          ? { code: string(failure.code)!, message: string(failure.message)! }
          : undefined],
      ]));
    }
    case "progress": {
      const description = string(payload.description);
      return description === undefined ? incomplete(type, payload, speaker) : decoded({ description });
    }
    case "notice": {
      const text = string(payload.text);
      if (!text) return incomplete(type, payload, speaker);
      return decoded(compact([
        ["level", payload.level === "warn" ? "warn" : "info"],
        ["code", string(payload.code)],
        ["text", text],
      ]));
    }
    case "thought": {
      const delta = string(payload.delta);
      return delta === undefined ? incomplete(type, payload, speaker) : decoded({ delta });
    }
    case "tool":
      return decoded(compact([
        ["phase", payload.phase === "progress" || payload.phase === "complete" ? payload.phase : "start"],
        ["id", string(payload.id) ?? ""],
        ["title", string(payload.title)], ["status", string(payload.status)],
        ["kind", string(payload.kind)], ["path", string(payload.path)],
        ["context", string(payload.context)], ["argsText", string(payload.argsText)],
        ["resultText", string(payload.resultText)], ["summary", string(payload.summary)],
        ["durationS", number(payload.durationS)], ["diffText", string(payload.diffText)],
      ]));
    case "plan": {
      const entries = Array.isArray(payload.entries)
        ? payload.entries.map((entry) => {
            const row = object(entry);
            return { text: string(row?.text) ?? "", status: string(row?.status) ?? "" };
          })
        : [];
      return decoded({ entries });
    }
    case "subagent": {
      const phase = string(payload.phase);
      if (!phase) return incomplete(type, payload, speaker);
      return decoded(compact([
        ["phase", phase], ["id", string(payload.id)], ["parentId", string(payload.parentId)],
        ["depth", integer(payload.depth)], ["goal", string(payload.goal)], ["model", string(payload.model)],
        ["taskIndex", integer(payload.taskIndex)], ["taskCount", integer(payload.taskCount)],
        ["toolName", string(payload.toolName)], ["text", string(payload.text)],
        ["status", string(payload.status)], ["summary", string(payload.summary)],
        ["durationS", number(payload.durationS)], ["inputTokens", integer(payload.inputTokens)],
        ["outputTokens", integer(payload.outputTokens)], ["costUsd", number(payload.costUsd)],
        ["filesRead", strings(payload.filesRead)], ["filesWritten", strings(payload.filesWritten)],
      ]));
    }
    case "usage":
      return decoded(compact([
        ["inputTokens", integer(payload.inputTokens)],
        ["cachedInputTokens", integer(payload.cachedInputTokens)],
        ["cacheCreationInputTokens", integer(payload.cacheCreationInputTokens)],
        ["outputTokens", integer(payload.outputTokens)],
        ["totalTokens", integer(payload.totalTokens)],
        ["inputTokensWithCache", integer(payload.inputTokensWithCache)],
        ["totalTokensComputed", integer(payload.totalTokensComputed)],
        ["contextUsedTokens", integer(payload.contextUsedTokens)],
        ["contextWindowTokens", integer(payload.contextWindowTokens)],
        ["costUsd", number(payload.costUsd)],
      ]));
    case "image": {
      const data = string(payload.data);
      const uri = string(payload.uri);
      if (data === undefined && uri === undefined) return incomplete(type, payload, speaker);
      return decoded(compact([
        ["mimeType", string(payload.mimeType) ?? "image/png"], ["data", data], ["uri", uri],
        ["alt", string(payload.alt)], ["name", string(payload.name)], ["path", string(payload.path)],
        ["size", integer(payload.size)], ["toolId", string(payload.toolId)],
      ]));
    }
    case "diff": {
      const path = string(payload.path);
      const newText = string(payload.newText);
      if (path === undefined || newText === undefined) return incomplete(type, payload, speaker);
      return decoded(compact([
        ["path", path], ["oldText", string(payload.oldText)], ["newText", newText],
        ["toolId", string(payload.toolId)],
      ]));
    }
    case "terminal": {
      const output = string(payload.output);
      if (output === undefined) return incomplete(type, payload, speaker);
      return decoded(compact([
        ["output", output], ["exitCode", integer(payload.exitCode)],
        ["truncated", payload.truncated === true], ["toolId", string(payload.toolId)],
      ]));
    }
    case "file": {
      const uri = string(payload.uri);
      if (uri === undefined) return incomplete(type, payload, speaker);
      return decoded(compact([
        ["uri", uri], ["name", string(payload.name)], ["path", string(payload.path)],
        ["mimeType", string(payload.mimeType)], ["size", integer(payload.size)],
        ["title", string(payload.title)], ["toolId", string(payload.toolId)],
      ]));
    }
    case "error":
      return decoded(compact([
        ["message", string(payload.message) ?? "Agent error"],
        ["code", string(payload.code)],
        ["retryable", typeof payload.retryable === "boolean" ? payload.retryable : undefined],
        ["requestId", string(payload.requestId)],
        ["correlationId", string(payload.correlationId)],
      ]));
    case "card": {
      const tag = string(payload.tag);
      const body = string(payload.payload);
      return tag === undefined || !body
        ? incomplete(type, payload, speaker)
        : decoded({ tag, payload: body });
    }
    case "capability": {
      const requestId = string(payload.requestId);
      const interactionClass = string(payload.interactionClass);
      const tool = string(payload.tool);
      const resourceId = string(payload.resourceId);
      // Acquisition has no resource id yet; an empty string is meaningful.
      if (!requestId || !interactionClass || !tool || resourceId === undefined) {
        return incomplete(type, payload, speaker);
      }
      return decoded({ requestId, interactionClass, tool, resourceId,
        ...(object(payload.args) ? { args: payload.args } : {}),
        ...(string(payload.instance) !== undefined ? { instance: payload.instance } : {}),
      });
    }
    case "consent": {
      const requestId = string(payload.requestId);
      if (!requestId) return incomplete(type, payload, speaker);
      return decoded(compact([
        ["requestId", requestId],
        ["command", string(payload.command) ?? ""],
        ["description", string(payload.description) ?? "dangerous command"],
        ["options", askOptions(payload.options)],
      ]));
    }
    case "ask": {
      const requestId = string(payload.requestId);
      const kind = payload.kind === "clarify" || payload.kind === "sudo" || payload.kind === "secret"
        ? payload.kind
        : undefined;
      if (!requestId || !kind) return incomplete(type, payload, speaker);
      return decoded(compact([
        ["kind", kind], ["requestId", requestId], ["prompt", string(payload.prompt) ?? ""],
        ["choices", strings(payload.choices)], ["masked", payload.masked === true],
        ["meta", string(payload.meta)],
        // The interaction contract, carried whole (see `askFields`).
        ["title", string(payload.title)], ["detail", string(payload.detail)],
        ["interactionClass", string(payload.interactionClass)],
        ["runtime", string(payload.runtime)],
        ["fields", askFields(payload.fields)],
      ]));
    }
    case "raw":
      return decoded({ method: string(payload.method) ?? "unknown", payload: payload.payload ?? null });
    case "done": {
      const reason = payload.reason === "complete" || payload.reason === "cancelled" || payload.reason === "error"
        ? payload.reason
        : undefined;
      // A receipted `done` is in shared history; `pendingShared` says this one
      // is not yet — only ever alongside NO receipt, so the two cannot disagree.
      const pendingShared = payload.pendingShared === true && eventSequence === undefined ? true : undefined;
      return decoded(compact([["reason", reason], ["pendingShared", pendingShared]]));
    }
    case "council_done":
      return decoded({
        spoke: strings(payload.spoke) ?? [],
        passed: strings(payload.passed) ?? [],
        errors: stringMap(payload.errors),
      });
    case "beat_order":
      return decoded({ sequence: strings(payload.sequence) ?? [] });
    case "speaker_state": {
      const phase = payload.phase === "reading" || payload.phase === "passed" || payload.phase === "speaking"
        ? payload.phase
        : undefined;
      return phase ? decoded({ phase }) : incomplete(type, payload, speaker);
    }
    case "identity": {
      const profile = string(payload.profile);
      if (!profile) return incomplete(type, payload, speaker);
      return decoded(compact([
        ["profile", profile], ["agentName", string(payload.agentName) ?? ""],
        ["accentIntent", accentIntent(string(payload.accentIntent))],
        ["responseLabel", string(payload.responseLabel)], ["toolPrefix", string(payload.toolPrefix)],
      ]));
    }
  }
}

const field = <T>(chunk: DecodedChunk, key: string): T | undefined => chunk.fields[key] as T | undefined;

/** Materialize the normalized T2 result as T1's typed web union. Validation and
 * defaulting have already happened; this switch only names the associated fields. */
export function materializeDecodedChunk(chunk: DecodedChunk): BoundaryChatChunk {
  const speaker = chunk.speaker;
  const withSpeaker = <T extends object>(value: T): T & {
    speaker?: string;
    native?: NativeEventEnvelope;
    lifecycle?: LifecycleEnvelope;
    eventId?: string;
    turnId?: string;
    eventSequence?: number;
    eventKind?: string;
    eventSessionId?: string;
    committedAt?: string;
    segmentId?: string;
    segmentOffset?: number;
  } => ({
    ...value,
    ...(speaker ? { speaker } : {}),
    ...(chunk.native ? { native: chunk.native } : {}),
    ...(chunk.lifecycle ? { lifecycle: chunk.lifecycle } : {}),
    ...(chunk.eventId ? { eventId: chunk.eventId } : {}),
    ...(chunk.turnId ? { turnId: chunk.turnId } : {}),
    ...(chunk.eventSequence !== undefined ? { eventSequence: chunk.eventSequence } : {}),
    ...(chunk.eventKind ? { eventKind: chunk.eventKind } : {}),
    ...(chunk.eventSessionId ? { eventSessionId: chunk.eventSessionId } : {}),
    ...(chunk.committedAt ? { committedAt: chunk.committedAt } : {}),
    ...(chunk.segmentId ? { segmentId: chunk.segmentId } : {}),
    ...(chunk.segmentOffset !== undefined ? { segmentOffset: chunk.segmentOffset } : {}),
  });
  switch (chunk.type) {
    case "text": return withSpeaker({ type: "text", delta: field<string>(chunk, "delta")! });
    case "audio": return withSpeaker({ type: "audio", mimeType: field<string>(chunk, "mimeType")!, data: field<string>(chunk, "data")! });
    case "session": return withSpeaker({ type: "session", sessionId: field<string>(chunk, "sessionId")! });
    case "route": return withSpeaker({ type: "route", ...(chunk.fields as Omit<Extract<BoundaryChatChunk, { type: "route" }>, "type" | "speaker">) });
    case "progress": return withSpeaker({ type: "progress", description: field<string>(chunk, "description")! });
    case "notice": return withSpeaker({ type: "notice", level: field<"info" | "warn">(chunk, "level")!, code: field<string>(chunk, "code"), text: field<string>(chunk, "text")! });
    case "thought": return withSpeaker({ type: "thought", delta: field<string>(chunk, "delta")! });
    case "tool": return withSpeaker({ type: "tool", ...(chunk.fields as Omit<Extract<BoundaryChatChunk, { type: "tool" }>, "type" | "speaker">) });
    case "plan": return withSpeaker({ type: "plan", entries: field<{ text: string; status: string }[]>(chunk, "entries") ?? [] });
    case "subagent": return withSpeaker({ type: "subagent", ...(chunk.fields as Omit<Extract<BoundaryChatChunk, { type: "subagent" }>, "type" | "speaker">) });
    case "usage": return withSpeaker({ type: "usage", ...chunk.fields });
    case "image": return withSpeaker({ type: "image", ...(chunk.fields as Omit<Extract<BoundaryChatChunk, { type: "image" }>, "type" | "speaker">) });
    case "diff": return withSpeaker({ type: "diff", ...(chunk.fields as Omit<Extract<BoundaryChatChunk, { type: "diff" }>, "type" | "speaker">) });
    case "terminal": return withSpeaker({ type: "terminal", ...(chunk.fields as Omit<Extract<BoundaryChatChunk, { type: "terminal" }>, "type" | "speaker">) });
    case "file": return withSpeaker({ type: "file", ...(chunk.fields as Omit<Extract<BoundaryChatChunk, { type: "file" }>, "type" | "speaker">) });
    case "error": {
      const code = field<string>(chunk, "code");
      const retryable = field<boolean>(chunk, "retryable");
      const requestId = field<string>(chunk, "requestId");
      const correlationId = field<string>(chunk, "correlationId");
      return withSpeaker({
        type: "error",
        message: field<string>(chunk, "message")!,
        ...(code !== undefined ? { code } : {}),
        ...(retryable !== undefined ? { retryable } : {}),
        ...(requestId !== undefined ? { requestId } : {}),
        ...(correlationId !== undefined ? { correlationId } : {}),
      });
    }
    case "card": return withSpeaker({ type: "card", tag: field<string>(chunk, "tag")!, payload: field<string>(chunk, "payload")! });
    case "capability": return withSpeaker({ type: "capability", ...(chunk.fields as Omit<Extract<BoundaryChatChunk, { type: "capability" }>, "type" | "speaker">) });
    case "consent": {
      const options = field<AskFieldOption[]>(chunk, "options");
      return withSpeaker({
        type: "consent",
        requestId: field<string>(chunk, "requestId")!,
        command: field<string>(chunk, "command")!,
        description: field<string>(chunk, "description")!,
        ...(options !== undefined ? { options } : {}),
      });
    }
    case "ask": return withSpeaker({ type: "ask", ...(chunk.fields as Omit<Extract<BoundaryChatChunk, { type: "ask" }>, "type" | "speaker">) });
    case "raw": return withSpeaker({ type: "raw", method: field<string>(chunk, "method") ?? "unknown", payload: chunk.fields.payload ?? null, ...(chunk.marker ? { marker: chunk.marker } : {}) });
    case "done": return withSpeaker({
      type: "done",
      reason: field<"complete" | "cancelled" | "error">(chunk, "reason"),
      ...(field<boolean>(chunk, "pendingShared") === true ? { pendingShared: true as const } : {}),
    });
    case "council_done": return withSpeaker({ type: "council_done", spoke: field<string[]>(chunk, "spoke") ?? [], passed: field<string[]>(chunk, "passed") ?? [], errors: field<Record<string, string>>(chunk, "errors") ?? {} });
    case "beat_order": return withSpeaker({ type: "beat_order", sequence: field<string[]>(chunk, "sequence") ?? [] });
    case "speaker_state": return withSpeaker({ type: "speaker_state", phase: field<"reading" | "passed" | "speaking">(chunk, "phase")! });
    case "identity": return withSpeaker({ type: "identity", ...(chunk.fields as Omit<Extract<BoundaryChatChunk, { type: "identity" }>, "type" | "speaker">) });
  }
}

/**
 * The engine's trailing receipt frame (device-held contract, slice 2).
 *
 * Every lane now reaches the door BEFORE it is stored, carrying the stable
 * `eventId` its commit will have. The commit happens in a per-turn background
 * flush; afterwards this frame says, on the same stream and before `done`,
 * which of those events committed and at which durable `sequence`. It carries
 * no payload — the door already showed what it names — so it is not a chunk of
 * the conversation and never goes through {@link chunkDecode} (which would
 * flatten it to an unrecognized `raw`). A transport hands it to its own sink,
 * exactly as it does `turn_admitted` and `turn_started`.
 */
export const COMMITTED_FRAME_TYPE = "turn_committed";

export interface CommittedReceipt {
  eventId: string;
  eventSequence: number;
  turnId?: string;
  eventKind?: string;
  eventSessionId?: string;
  committedAt?: string;
  /** Present for an assembled text/thought message: the `segmentId` its live deltas carried. */
  segmentId?: string;
}

export interface CommittedFrame {
  type: typeof COMMITTED_FRAME_TYPE;
  turnId: string;
  receipts: CommittedReceipt[];
}

/**
 * Read one engine frame as a committed-receipt frame, or `null` when it is not
 * one. Receipts missing an `eventId` or an integer sequence are dropped rather
 * than completed: a receipt is a fact the ledger stated or it is nothing.
 */
export function decodeCommittedFrame(input: unknown): CommittedFrame | null {
  let value = input;
  if (typeof input === "string") {
    try {
      value = JSON.parse(input);
    } catch {
      return null;
    }
  }
  const frame = object(value);
  if (!frame || frame.type !== COMMITTED_FRAME_TYPE) return null;
  const turnId = string(frame.turnId);
  if (!turnId || !Array.isArray(frame.receipts)) return null;
  const receipts = frame.receipts.flatMap((entry): CommittedReceipt[] => {
    const receipt = object(entry);
    const eventId = string(receipt?.eventId);
    const eventSequence = integer(receipt?.eventSequence) ?? integer(receipt?.sequence);
    if (!receipt || !eventId || eventSequence === undefined) return [];
    return [{
      eventId,
      eventSequence,
      ...compact([
        ["turnId", string(receipt.turnId)],
        ["eventKind", string(receipt.eventKind)],
        ["eventSessionId", string(receipt.eventSessionId)],
        ["committedAt", string(receipt.committedAt)],
        ["segmentId", string(receipt.segmentId)],
      ]),
    }];
  });
  return { type: COMMITTED_FRAME_TYPE, turnId, receipts };
}

export function decodeChatChunk(input: unknown): BoundaryChatChunk {
  return materializeDecodedChunk(chunkDecode(input));
}
