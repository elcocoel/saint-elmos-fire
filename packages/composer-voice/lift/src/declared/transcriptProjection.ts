// transcriptProjection.ts
// T3 · door-neutral transcript + in-flight activity projection. The display
// choices follow the web reference; the live-edge readout is the scroll contract.

import type { AccentIntent } from "./accentIntent";
import type { ChunkMarkerKind, DecodedChunk } from "./chunkDecode";

export type TranscriptRowSource = "live" | "persisted";
export type TranscriptInputRole = "operator" | "user" | "assistant" | "speaker" | "system" | "tool";

export interface TranscriptInputRow {
  id: string;
  source: TranscriptRowSource;
  role: TranscriptInputRole;
  content: string;
  speaker?: string;
  complete?: boolean;
  artifactCount?: number;
  accentIntent?: AccentIntent;
}

export interface TranscriptActivityItem {
  id?: string;
  phase?: string;
  title?: string;
  status?: string;
  goal?: string;
  text?: string;
  summary?: string;
}

export interface TranscriptNotice {
  level: "info" | "warn";
  code?: string;
  text: string;
}

export interface TranscriptUnrecognized {
  method: string;
  markerKind?: ChunkMarkerKind;
  /**
   * The runtime's own event, whole.
   *
   * A method NAME told a person that something happened and nothing about
   * what. The event already crossed the wire intact; this is the last hop
   * that was throwing the body away. Optional so a surface that has only a
   * name (an older stream, a marker) is still expressible.
   */
  payload?: unknown;
}

export interface TranscriptActivitySnapshot {
  thinking?: string;
  progress?: string;
  plan?: { text: string; status: string }[];
  tools?: TranscriptActivityItem[];
  subagents?: TranscriptActivityItem[];
  artifactCount?: number;
  notices?: TranscriptNotice[];
  unrecognized?: TranscriptUnrecognized[];
  terminalReason?: string;
}

export interface TranscriptProjectionInput {
  rows: TranscriptInputRow[];
  chunks: DecodedChunk[];
  activities: TranscriptActivitySnapshot[];
}

export interface TranscriptIdentity {
  profile: string;
  agentName: string;
  accentIntent: AccentIntent;
  responseLabel?: string;
  toolPrefix?: string;
}

export interface TranscriptRenderRow {
  id: string;
  role: "operator" | "assistant" | "system";
  content: string;
  speaker?: string;
  complete: boolean;
  artifactCount: number;
  accentIntent: AccentIntent;
}

export interface TranscriptLiveEdgeReadout {
  rowCount: number;
  rowCharacters: number;
  artifactCount: number;
  activityItemCount: number;
  activityCharacters: number;
  contentKey: string;
}

export interface TranscriptRenderProjection {
  rows: TranscriptRenderRow[];
  notices: TranscriptNotice[];
  unrecognized: TranscriptUnrecognized[];
  terminalReason: string | null;
  identity: TranscriptIdentity | null;
  liveEdge: TranscriptLiveEdgeReadout;
}

const MEDIA_RE = /MEDIA:\s*\S+/g;
const TURN_PROMPT_MARKER = "\nSpoken user request:\n";
const CONTEXT_PREFIXES = ["Shared-memory context for this turn:", "Babel context for this turn:"];

export function stripTranscriptMarkers(text: string): string {
  if (!text.includes("MEDIA:") && !text.includes("[[audio_as_voice]]")) return text.trimEnd();
  return text
    .replace(MEDIA_RE, "")
    .replace(/\[\[audio_as_voice\]\]/g, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function unwrapTranscriptPrompt(text: string): string {
  const marker = text.lastIndexOf(TURN_PROMPT_MARKER);
  if (marker !== -1) text = text.slice(marker + TURN_PROMPT_MARKER.length);
  const leftTrimmed = text.replace(/^\s+/, "");
  if (CONTEXT_PREFIXES.some((prefix) => leftTrimmed.startsWith(prefix))) {
    const lastParagraph = text.lastIndexOf("\n\n");
    if (lastParagraph !== -1) text = text.slice(lastParagraph + 2);
  }
  return text.trim();
}

export function isInjectedTranscriptContext(text: string): boolean {
  const value = text.trimStart();
  return value.startsWith("[CONTEXT COMPACTION")
    || value.startsWith("[CONTEXT ")
    || value.startsWith("<untrusted_tool_result");
}

function identityFrom(chunk: DecodedChunk): TranscriptIdentity | null {
  if (chunk.type !== "identity") return null;
  const profile = typeof chunk.fields.profile === "string" ? chunk.fields.profile : "";
  if (!profile) return null;
  return {
    profile,
    agentName: typeof chunk.fields.agentName === "string" ? chunk.fields.agentName : "",
    accentIntent:
      chunk.fields.accentIntent === "warm"
      || chunk.fields.accentIntent === "cool"
      || chunk.fields.accentIntent === "crimson"
        ? chunk.fields.accentIntent
        : "neutral",
    ...(typeof chunk.fields.responseLabel === "string" ? { responseLabel: chunk.fields.responseLabel } : {}),
    ...(typeof chunk.fields.toolPrefix === "string" ? { toolPrefix: chunk.fields.toolPrefix } : {}),
  };
}

function projectRows(rows: TranscriptInputRow[], identity: TranscriptIdentity | null): TranscriptRenderRow[] {
  const output: TranscriptRenderRow[] = [];
  for (const row of rows) {
    let role: TranscriptRenderRow["role"];
    if (row.role === "operator" || row.role === "user") role = "operator";
    else if (row.role === "assistant" || row.role === "speaker") role = "assistant";
    else if (row.role === "system") role = "system";
    else continue;

    let content = row.content;
    if (row.source === "persisted" && role === "operator") {
      content = unwrapTranscriptPrompt(content);
      if (!content || isInjectedTranscriptContext(content)) continue;
    } else {
      content = stripTranscriptMarkers(content);
      if (row.source === "persisted" && !content) continue;
    }

    output.push({
      id: row.id,
      role,
      ...(row.speaker ? { speaker: row.speaker } : {}),
      content,
      complete: row.complete === true,
      artifactCount: row.artifactCount ?? 0,
      accentIntent: row.accentIntent ?? (role === "assistant" ? identity?.accentIntent ?? "neutral" : "neutral"),
    });
  }
  return output;
}

function stable(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value ?? null);
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${stable(record[key])}`).join(",")}}`;
}

function utf8Count(value: string): number {
  return new TextEncoder().encode(value).length;
}

function fnv1a32(value: string): string {
  let hash = 0x811c9dc5;
  for (const byte of new TextEncoder().encode(value)) {
    hash ^= byte;
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

function liveEdge(
  rows: TranscriptRenderRow[],
  chunks: DecodedChunk[],
  activities: TranscriptActivitySnapshot[],
): TranscriptLiveEdgeReadout {
  const activityItemCount = activities.reduce((count, activity) => count
    + (activity.thinking ? 1 : 0)
    + (activity.progress ? 1 : 0)
    + (activity.plan?.length ?? 0)
    + (activity.tools?.length ?? 0)
    + (activity.subagents?.length ?? 0)
    + (activity.artifactCount ?? 0)
    + (activity.notices?.length ?? 0)
    + (activity.unrecognized?.length ?? 0)
    + (activity.terminalReason ? 1 : 0), 0);
  const activitySignature = stable({ chunks, activities });
  const signature = stable({ rows, chunks, activities });
  return {
    rowCount: rows.length,
    rowCharacters: rows.reduce((sum, row) => sum + utf8Count(row.content), 0),
    artifactCount: rows.reduce((sum, row) => sum + row.artifactCount, 0)
      + activities.reduce((sum, activity) => sum + (activity.artifactCount ?? 0), 0),
    activityItemCount,
    activityCharacters: utf8Count(activitySignature),
    contentKey: fnv1a32(signature),
  };
}

export function transcriptProjection(input: TranscriptProjectionInput): TranscriptRenderProjection {
  let identity: TranscriptIdentity | null = null;
  const notices: TranscriptNotice[] = [];
  const unrecognized: TranscriptUnrecognized[] = [];
  let terminalReason: string | null = null;

  for (const chunk of input.chunks) {
    identity = identityFrom(chunk) ?? identity;
    if (chunk.type === "notice" && typeof chunk.fields.text === "string") {
      notices.push({
        level: chunk.fields.level === "warn" ? "warn" : "info",
        ...(typeof chunk.fields.code === "string" ? { code: chunk.fields.code } : {}),
        text: chunk.fields.text,
      });
    } else if (chunk.type === "raw") {
      unrecognized.push({
        method: typeof chunk.fields.method === "string" ? chunk.fields.method : "unknown",
        ...(chunk.marker ? { markerKind: chunk.marker.kind } : {}),
        // The runtime's own event, not just its name. Dedup below keeps the
        // FIRST occurrence, so the body a reader opens is the one that arrived.
        ...(chunk.fields.payload !== undefined ? { payload: chunk.fields.payload } : {}),
      });
    } else if (chunk.type === "done") {
      terminalReason = typeof chunk.fields.reason === "string" ? chunk.fields.reason : "complete";
    }
  }

  for (const activity of input.activities) {
    notices.push(...(activity.notices ?? []));
    unrecognized.push(...(activity.unrecognized ?? []));
    if (activity.terminalReason) terminalReason = activity.terminalReason;
  }


  const rows = projectRows(input.rows, identity);
  return {
    rows,
    notices,
    // DISTINCT EVENTS, IN ORDER. This collapsed to the first entry per
    // method, which turned a record of what happened into a list of what kinds
    // of thing happened — and silently threw away every later payload. The two
    // inputs are the caller's to choose; a caller that supplies the same event
    // through both is duplicating it, and hiding that here would be the same
    // mistake one level up.
    unrecognized,
    terminalReason,
    identity,
    liveEdge: liveEdge(rows, input.chunks, input.activities),
  };
}

