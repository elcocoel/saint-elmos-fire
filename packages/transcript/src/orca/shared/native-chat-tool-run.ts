// Ported from stablyai/orca @ ccd4592:
//   src/shared/native-chat/native-chat-work-run.ts (nativeChatWorkRunSpans verbatim; nativeChatWorkRunMember's rules)
//   src/renderer/src/components/native-chat/tools/runs/native-chat-transcript-work-runs.ts (each row's facts)
//   src/shared/native-chat/tools/native-chat-tool-run-sentence.ts (the sentence, its English copy and joiners)
//   src/shared/native-chat/tools/native-chat-tool-run-header.ts, native-chat-tool-run-outcome.ts
//   src/shared/native-chat/tools/native-chat-tool-icon.ts (categories and glyph names)
//   src/shared/native-chat/tools/native-chat-tool-line-label.ts, native-chat-tool-line-view.ts
//   src/shared/native-chat/tools/native-chat-tool-summary.ts, native-chat-tool-preview-prefix.ts,
//     native-chat-tool-input-text.ts (what a call's input reads as)
//   src/shared/native-chat/tools/native-chat-tool-activity.ts (command names, the live call, the count copy)
//   src/shared/native-chat/tools/native-chat-tool-identity.ts (mcpToolIdentity, formatToolDuration)
//   src/shared/native-chat/tools/native-chat-diff.ts (EDIT_TOOL_NAMES), native-chat-edit-patch-files.ts
//     (isNativeChatFileCountPath)
//   src/shared/native-chat/input/native-chat-ask-row.ts (isNativeChatAskCall, the ask split, the ask subject)
//   src/shared/native-chat/transcript/native-chat-reasoning-row.ts (nativeChatReasoningHeadline)
//   src/shared/native-chat/transcript/native-chat-turn-status.ts (formatNativeChatDuration)
//   src/shared/agent-journal-tool-call-lifecycle.ts (agentJournalToolCallLifecycle)
//   src/shared/agent-status/lifecycle/agent-question-answered-intent.ts (isAskUserQuestionTool)
//   src/shared/orca-browser-cli-commands.ts, src/shared/orca-cli-invocations.ts,
//     src/shared/agent-status/process/agent-command-line-entrypoint.ts (tokenizeCommandLine),
//     src/shared/command-token-scanner.ts (getCommandTokenPathBasename)
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes:
//   - Orca reads NativeChatBlock call/result pairs. Here one ItemView is one call, read from its Orca journal
//     body (item.orca.body) by toolCallFromItem; Orca's own projection makes the same one-call row. The
//     output never reaches the page, so a call "has a result" when the server kept its size (outputChars),
//     and that result is an error when the call failed (Orca's projection rule).
//   - The input arrives as a JSON string capped at 2000 chars. It is parsed; a cut-off object keeps the
//     fields that arrived whole and the string it was cut in, ending in '…' (inputTruncated says so).
//   - workRunSegments stands in for Orca's transcript slots: one turn's ItemViews in order, each row's
//     member / draws / scope facts read from its Orca item, then Orca's spans. A lone call is a run of one.
//   - English only: Orca's i18n fallbacks, which are its shared English records.
//   - Another app's call carries the pictures it gave back (`images`), for the run's strip.
//   - A Codex Diff carries its patch (`patch`), for the line's diff view.
//   - A command is also known by the label Fire's own connection gives it (COMMAND_TOOL_NAMES, 'run command').
//   - Not carried: lead rows (prose heading a run: journal prose and calls are separate items), subagent
//     rosters, background tasks, task lists, viewed images, browser page buttons, web search hits,
//     command languages (highlighting).
import type { ItemView } from '@elmo/orca-client/companion-api';
import type { NativeChatImageRefBlock } from '../components/native-chat/media/images/native-chat-image-label';
import { sliceAtCodeUnitLimit } from '@elmo/ui/orca/shared/surrogate-safe-text-slice';

// ── the call, read from an ItemView ─────────────────────────────────────────

export type OrcaMcpIdentity = Readonly<{ server: string; tool: string }>;

/** A call's input as the page holds it: the parsed object (or array), the raw string, or nothing. */
export type OrcaToolInput = Readonly<Record<string, unknown>> | readonly unknown[] | string | null;

/** One tool call, from one ItemView. */
export type OrcaToolCall = Readonly<{
  itemId: string;
  name: string;
  /** Orca's lifecycle: 'running' | 'completed' | 'failed' (a newer host may send another word). */
  state: string | null;
  /** Orca's finer ending beside `failed`: 'interrupted' (a stop cut it short), 'unverifiable', … */
  endedAs: string | null;
  exitCode: number | null;
  durationMs: number | null;
  input: OrcaToolInput;
  /** The input was cut at the server's cap; the last string field ends in '…'. */
  inputTruncated: boolean;
  /** The output's size; the output itself never reaches the page. Null when the call had none. */
  detailAvailable?: boolean;
  /** The app's own rules turned it away: its words, already here as the recorded output, show at once. */
  refused?: boolean;
  /** A running call that prints: changes with what it printed so far (engine homes/chat.py `_call_items`). */
  printed?: number;
  recordedInput?: string;
  recordedOutput?: { text: string; partial: boolean };
  outputChars: number | null;
  /** How a finished test run went, in its output's own words: "48 passed" (engine saint_elmo_kit/outcome.py). */
  outcome?: string;
  mcpIdentity?: OrcaMcpIdentity;
  /** The pages a web search found, as its app sent them (Orca's field; engine homes/chat.py `_call_items`). */
  webSearchResults?: readonly OrcaWebSearchResult[];
  /** A Codex Diff's unified patch as the page holds it (the engine may keep only its head). */
  patch?: Readonly<{ head: string; truncated: boolean }>;
  /** The pictures the call gave back, as its app sent them (engine homes/chat.py `_call_pictures`). */
  images?: readonly NativeChatImageRefBlock[];
  /** The chart or small page the call brought. */
  page?: OrcaCallPage;
}>;

/** A call's page, by the engine's name for it; `version` changes when Orca keeps a newer one for the same row. */
export type OrcaCallPage = Readonly<{ id: string; version?: string; server?: string }>;

type Body = Readonly<Record<string, unknown>>;

function bodyOf(item: ItemView): Body | null {
  const body = item.orca?.body;
  return body && typeof body === 'object' ? (body as Body) : null;
}

const str = (value: unknown): string | null => (typeof value === 'string' ? value : null);
const safeInt = (value: unknown): number | null =>
  typeof value === 'number' && Number.isSafeInteger(value) ? value : null;
const nonNegative = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;

/** Read the server's input text back into Orca's input: parsed when it is JSON, salvaged when it was cut. */
export function readOrcaToolInput(raw: unknown): { input: OrcaToolInput; truncated: boolean } {
  if (raw === null || raw === undefined) {
    return { input: null, truncated: false };
  }
  if (typeof raw === 'object') {
    return { input: raw as OrcaToolInput, truncated: false };
  }
  if (typeof raw !== 'string') {
    return { input: String(raw), truncated: false };
  }
  // Orca's normalizeToolInput: only an object or array is decoded; prose strings stay as they are.
  const first = raw.trimStart()[0];
  if (first !== '{' && first !== '[') {
    return { input: raw, truncated: false };
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed !== null && typeof parsed === 'object') {
      return { input: parsed as OrcaToolInput, truncated: false };
    }
  } catch {
    if (first === '{') {
      const salvaged = salvageCutObject(raw);
      if (salvaged) {
        return { input: salvaged, truncated: true };
      }
    }
  }
  return { input: raw, truncated: false };
}

/** The top-level fields of a JSON object cut short: every whole field, then the string it was cut in. */
function salvageCutObject(text: string): Record<string, unknown> | null {
  const out: Record<string, unknown> = {};
  let index = text.indexOf('{') + 1;
  const skipSpace = (): void => {
    while (index < text.length && /\s/.test(text[index]!)) index += 1;
  };
  // A JSON string from `index` (its opening quote): its value, and whether its closing quote arrived.
  const readString = (): { value: string; complete: boolean } => {
    const start = index;
    index += 1;
    while (index < text.length) {
      const char = text[index]!;
      if (char === '\\') {
        index += 2;
        continue;
      }
      if (char === '"') {
        index += 1;
        try {
          return { value: JSON.parse(text.slice(start, index)) as string, complete: true };
        } catch {
          return { value: text.slice(start + 1, index - 1), complete: true };
        }
      }
      index += 1;
    }
    // Cut inside the string: drop a half escape, then decode what arrived.
    const partial = text.slice(start + 1).replace(/\\u[0-9a-fA-F]{0,3}$|\\$/, '');
    try {
      return { value: JSON.parse(`"${partial}"`) as string, complete: false };
    } catch {
      return { value: partial, complete: false };
    }
  };
  // The end of a whole non-string value from `index`, or -1 when the text ends first.
  const valueEnd = (): number => {
    let depth = 0;
    let at = index;
    while (at < text.length) {
      const char = text[at]!;
      if (char === '"') {
        at += 1;
        while (at < text.length && text[at] !== '"') at += text[at] === '\\' ? 2 : 1;
        if (at >= text.length) return -1;
      } else if (char === '{' || char === '[') {
        depth += 1;
      } else if (char === '}' || char === ']') {
        if (depth === 0) return at;
        depth -= 1;
        if (depth === 0) return at + 1;
      } else if (depth === 0 && (char === ',' || /\s/.test(char))) {
        return at;
      }
      at += 1;
    }
    return -1;
  };
  for (;;) {
    skipSpace();
    if (text[index] !== '"') break;
    const key = readString();
    if (!key.complete) break;
    skipSpace();
    if (text[index] !== ':') break;
    index += 1;
    skipSpace();
    if (index >= text.length) break;
    if (text[index] === '"') {
      const value = readString();
      out[key.value] = value.complete ? value.value : `${value.value}…`;
      if (!value.complete) break;
    } else {
      const end = valueEnd();
      if (end < 0) break;
      try {
        out[key.value] = JSON.parse(text.slice(index, end));
      } catch {
        break;
      }
      index = end;
    }
    skipSpace();
    if (text[index] !== ',') break;
    index += 1;
  }
  return Object.keys(out).length > 0 ? out : null;
}

function readMcpIdentity(value: unknown): OrcaMcpIdentity | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const { server, tool } = value as Record<string, unknown>;
  return typeof server === 'string' && typeof tool === 'string' ? { server, tool } : undefined;
}

/** Orca's toolWebSearchResults: a bounded list, only addresses that are safe to open. */
export type OrcaWebSearchResult = Readonly<{ title: string; url: string }>;
export function toolWebSearchResults(value: unknown): OrcaWebSearchResult[] {
  const results: OrcaWebSearchResult[] = [];
  const seen = new Set<string>();
  for (const entry of Array.isArray(value) ? value.slice(0, 100) : []) {
    const url = str(entry?.url)?.trim();
    if (!url || url.length > 2048 || !/^https?:\/\//i.test(url)) continue;
    try {
      const parsed = new URL(url);
      if (!parsed.hostname || parsed.username || parsed.password || seen.has(parsed.href)) continue;
      seen.add(parsed.href);
    } catch {
      continue;
    }
    results.push({ title: (str(entry.title) ?? '').trim().slice(0, 200) || url, url });
    if (results.length === 5) break;
  }
  return results;
}

/** The pictures of an app's call: `image-ref` blocks beside its input. Orca's own calls have none. */
function readImages(body: Body): { images?: readonly NativeChatImageRefBlock[] } {
  const images = (Array.isArray(body.blocks) ? body.blocks : []).flatMap((block): NativeChatImageRefBlock[] => {
    const path = block?.type === 'image-ref' ? str(block.path) : null;
    return path ? [{ type: 'image-ref', path }] : [];
  });
  return images.length > 0 ? { images } : {};
}

/** The chart or small page of a call (engine: homes/chat.py `_call_items`, orca_chat.py `orca_passthrough`). */
export function pageOfItem(item: ItemView): OrcaCallPage | undefined {
  const page = bodyOf(item)?.page as OrcaCallPage | undefined;
  return typeof page?.id === 'string' ? page : undefined;
}

/** One tool call from one ItemView (Orca's tool-call or diff item), or null for any other row. */
export function toolCallFromItem(item: ItemView): OrcaToolCall | null {
  const body = bodyOf(item);
  if (body?.kind === 'tool-call') {
    const { input, truncated } = readOrcaToolInput(body.input);
    const mcpIdentity = readMcpIdentity(body.mcpIdentity);
    const found = toolWebSearchResults(body.webSearchResults);
    return {
      itemId: item.itemId,
      name: str(body.name) ?? '',
      state: str(body.state),
      endedAs: str(body.endedAs),
      exitCode: safeInt(body.exitCode),
      durationMs: nonNegative(body.durationMs ?? body.duration_ms),
      input,
      inputTruncated: truncated,
      outputChars: nonNegative(body.outputChars),
      ...(body.detailAvailable === true ? { detailAvailable: true } : {}),
      ...(typeof body.outcome === 'string' ? { outcome: body.outcome } : {}),
      ...(found.length > 0 ? { webSearchResults: found } : {}),
      ...(str(body.refused) ? { refused: true, recordedOutput: { text: str(body.refused)!, partial: false } } : {}),
      ...(typeof body.printed === 'number' ? { printed: body.printed } : {}),
      ...(mcpIdentity ? { mcpIdentity } : {}),
      ...readImages(body),
      ...(pageOfItem(item) ? { page: pageOfItem(item) } : {}),
    };
  }
  if (body?.kind === 'diff') {
    // Codex rewrites an edit's apply_patch call into a diff once its changes exist (Orca: a settled
    // `Diff` call on its path, with the patch as its result).
    const patch = body.patch && typeof body.patch === 'object' ? (body.patch as Record<string, unknown>) : null;
    const head = patch ? str(patch.head) : null;
    return {
      itemId: item.itemId,
      name: 'Diff',
      state: null,
      endedAs: null,
      exitCode: null,
      durationMs: null,
      input: { path: str(body.path) ?? '' },
      inputTruncated: false,
      outputChars: nonNegative(patch?.byteLength) ?? (head === null ? 0 : head.length),
      ...(head !== null ? { patch: { head, truncated: patch?.truncated === true } } : {}),
      ...readImages(body),
      ...(pageOfItem(item) ? { page: pageOfItem(item) } : {}),
    };
  }
  if (!body && item.kind === 'tool-call' && item.tool) {
    // A server older than Orca's pass-through: the summary (the command, or the input as JSON) stands in.
    const { input, truncated } = readOrcaToolInput(item.tool.input ?? item.tool.summary ?? null);
    return {
      itemId: item.itemId,
      name: item.tool.name ?? '',
      state: item.tool.state ?? null,
      endedAs: null,
      exitCode: safeInt(item.tool.exitCode),
      durationMs: null,
      input,
      inputTruncated: truncated,
      outputChars: null,
      ...(item.tool.input ? { recordedInput: item.tool.input } : {}),
      ...(item.tool.output ? { recordedOutput: { text: item.tool.output, partial: item.tool.partial ?? false } } : {}),
    };
  }
  return null;
}

// ── lifecycle (agent-journal-tool-call-lifecycle.ts) ─────────────────────────

export type OrcaToolCallLifecycle = string | 'interrupted' | undefined;

/** Undefined when the lane reports no lifecycle, as legacy transcripts do. */
export function agentJournalToolCallLifecycle(call: Pick<OrcaToolCall, 'state' | 'endedAs'>): OrcaToolCallLifecycle {
  if (call.state === null) return undefined;
  return call.state === 'failed' && call.endedAs === 'interrupted' ? 'interrupted' : call.state;
}

/** Orca pairs a call with its result; here the result is known only by its kept size. */
function resultOf(call: OrcaToolCall): { isError: boolean } | undefined {
  // Interrupted output is not an error reported by the tool (Orca's projection).
  return call.outputChars === null ? undefined : { isError: agentJournalToolCallLifecycle(call) === 'failed' };
}

// ── previews (native-chat-tool-preview-prefix.ts) ───────────────────────────

export const MAX_TOOL_PREVIEW_LENGTH = 80;
const SHORT_INPUT_LENGTH = 160;

// One extra normalized code unit proves truncation and inequality with an 80-unit label.
export function collapsedToolInputPrefix(input: string): string {
  if (input.length <= SHORT_INPUT_LENGTH) {
    return input.replace(/\s+/g, ' ').trim();
  }
  let collapsed = '';
  let pendingSpace = false;
  const whitespace = /\s+/y;
  for (let index = 0; index < input.length; ) {
    whitespace.lastIndex = index;
    if (whitespace.test(input)) {
      index = whitespace.lastIndex;
      pendingSpace = collapsed.length > 0;
      continue;
    }
    if (pendingSpace) {
      collapsed += ' ';
      pendingSpace = false;
    }
    collapsed += input[index++];
    if (collapsed.length > MAX_TOOL_PREVIEW_LENGTH) {
      return collapsed;
    }
  }
  return collapsed;
}

/** Strip login-shell wrappers only when the entire remainder is one quoted shell word. Pipelines/unpaired
 *  quotes stay literal. Run before clipping: the closing quote proves the wrapper. */
const LOGIN_SHELL_PREFIX = /^\s*(?:[^'"]*[\\/])?(?:ba|z|k|da|fi)?sh(?:\.exe)?\s+-[a-zA-Z]*c\s+(?=['"])/;
/** The same on Windows, where Codex starts PowerShell by its whole path, in quotes (its own flags: shell-command/src/powershell.rs). */
const POWERSHELL_PREFIX = /^\s*"?(?:[^'"]*[\\/])?(?:powershell|pwsh)(?:\.exe)?"?(?:\s+-no(?:logo|profile))*\s+-c(?:ommand)?\s+(?=['"])/i;
const DOUBLE_QUOTED_RUN = /[^"\\]+/y;
const DOUBLE_QUOTE_ESCAPABLE = '$`"\\\n';
// Characters a POSIX argv join leaves bare; anything else bare is shell syntax, not a word.
const PLAIN_WORD_CHAR = /[\w@%+=:,./\]-]/;

export function unwrapLoginShellCommand(command: string): string {
  const prefix = LOGIN_SHELL_PREFIX.exec(command) ?? POWERSHELL_PREFIX.exec(command);
  const words = prefix ? posixShellWords(command.slice(prefix[0].length).trimEnd()) : null;
  return words?.length === 1 ? words[0]! : command;
}

/** The words of a POSIX-quoted argv, as agents join it. Null for text that is more than a quoted argv. */
export function posixShellWords(text: string): string[] | null {
  const words: string[] = [];
  let word: string | null = null;
  let index = 0;
  while (index < text.length) {
    const char = text[index]!;
    if (char === ' ' || char === '\t') {
      if (word !== null) {
        words.push(word);
      }
      word = null;
      index += 1;
      continue;
    }
    word ??= '';
    if (char === "'") {
      const end = text.indexOf("'", index + 1);
      if (end === -1) {
        return null;
      }
      word += text.slice(index + 1, end);
      index = end + 1;
    } else if (char === '"') {
      index += 1;
      for (;;) {
        DOUBLE_QUOTED_RUN.lastIndex = index;
        if (DOUBLE_QUOTED_RUN.test(text)) {
          word += text.slice(index, DOUBLE_QUOTED_RUN.lastIndex);
          index = DOUBLE_QUOTED_RUN.lastIndex;
        }
        if (index >= text.length) {
          return null;
        }
        if (text[index] === '"') {
          index += 1;
          break;
        }
        const next = text[index + 1];
        if (next !== undefined && DOUBLE_QUOTE_ESCAPABLE.includes(next)) {
          // A backslash-newline inside double quotes is a line continuation.
          word += next === '\n' ? '' : next;
          index += 2;
        } else {
          word += '\\';
          index += 1;
        }
      }
    } else if (char === '\\' && index + 1 < text.length) {
      word += text[index + 1] === '\n' ? '' : text[index + 1];
      index += 2;
    } else if (PLAIN_WORD_CHAR.test(char)) {
      word += char;
      index += 1;
    } else {
      return null;
    }
  }
  if (word !== null) {
    words.push(word);
  }
  return words;
}

// ── input display (native-chat-tool-summary.ts) ─────────────────────────────

const MAX_PREVIEW_STRING_INPUT = 160;
const MAX_PREVIEW_COLLECTION_ITEMS = 8;
const MAX_PREVIEW_DEPTH = 2;
// Prefer search term over command when classified rows carry both. directory labels scans/listings but is
// not an open-file target.
const PRIMARY_ARG_KEYS = ['query', 'pattern', 'directory', 'command', 'cmd', 'url', 'description'] as const;
const COMMAND_ARG_KEYS = ['command', 'cmd'] as const;

export type ToolInputDisplay = { label: string; filePath: string | null };

export function summarizeToolInput(input: unknown): string {
  // Strip shell wrappers before clipping because their closing quote proves the match.
  const collapsed = collapsedToolInputPrefix(unwrapLoginShellCommand(formatToolInputPreview(input)));
  return collapsed.length <= MAX_TOOL_PREVIEW_LENGTH ? collapsed : `${collapsed.slice(0, MAX_TOOL_PREVIEW_LENGTH - 1)}…`;
}

/** The row's words for an input: the target path, else a primary argument, else bounded JSON. */
export function createToolInputDisplay(input: unknown): ToolInputDisplay {
  const normalized = normalizeToolInput(input);
  const filePath = normalizedToolFilePath(normalized);
  return { label: describeNormalizedToolInput(normalized, filePath), filePath };
}

function describeNormalizedToolInput(input: unknown, path: string | null): string {
  if (path) {
    return summarizeToolPath(path);
  }
  if (input && typeof input === 'object') {
    // Concrete target/action first; prose `description` only as a last resort.
    const primary = firstPrimaryToolArg(input as Record<string, unknown>, PRIMARY_ARG_KEYS);
    if (primary) {
      return primary;
    }
  }
  return summarizeToolInput(input);
}

function normalizedToolFilePath(input: unknown): string | null {
  if (!input || typeof input !== 'object') {
    return null;
  }
  const value = input as Record<string, unknown>;
  // A search path is usually a scan root: no file link for it.
  const directory = isSearchToolInput(value) ? undefined : value.path;
  const path = value.file_path ?? value.filePath ?? directory ?? value.notebook_path ?? firstPatchChangePath(value);
  return typeof path === 'string' && path.length > 0 ? path : null;
}

function firstPatchChangePath(value: Record<string, unknown>): unknown {
  if (!Array.isArray(value.changes)) {
    return undefined;
  }
  for (const change of value.changes) {
    if (typeof change === 'object' && change !== null && typeof (change as { path?: unknown }).path === 'string') {
      return (change as { path: string }).path;
    }
  }
  return undefined;
}

/** Raw shell command distinguishes Codex classified read/search/list from same-named Claude tools. */
export function toolInputCommand(input: unknown): string | null {
  const normalized = normalizeToolInput(input);
  return isToolInputRecord(normalized) ? firstPrimaryToolArg(normalized, COMMAND_ARG_KEYS) : null;
}

function isToolInputRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Decode JSON-string arguments for structural readers; retain prose strings. */
export function normalizeToolInput(input: unknown): unknown {
  if (typeof input !== 'string') {
    return input;
  }
  const first = input.trimStart()[0];
  if (first !== '{' && first !== '[') {
    return input;
  }
  try {
    const parsed: unknown = JSON.parse(input);
    return parsed !== null && typeof parsed === 'object' ? parsed : input;
  } catch {
    return input;
  }
}

function isSearchToolInput(value: Record<string, unknown>): boolean {
  return summarizePrimaryToolArg(value.query) !== null || summarizePrimaryToolArg(value.pattern) !== null;
}

/** Skip blank keys so later populated arguments remain eligible labels. */
function firstPrimaryToolArg(value: Record<string, unknown>, keys: readonly string[]): string | null {
  for (const key of keys) {
    const summary = summarizePrimaryToolArg(value[key]);
    if (summary) {
      return summary;
    }
  }
  return null;
}

/** Trim paths from the front to preserve the distinguishing basename. */
function summarizeToolPath(path: string): string {
  const collapsed = path.replace(/\s+/g, ' ').trim();
  if (collapsed.length <= MAX_TOOL_PREVIEW_LENGTH) {
    return collapsed;
  }
  const tail = collapsed.slice(collapsed.length - (MAX_TOOL_PREVIEW_LENGTH - 1));
  // Start at a segment boundary so the label doesn't open mid-name.
  const boundary = tail.search(/[\\/]/);
  return `…${boundary > 0 ? tail.slice(boundary) : tail}`;
}

/** A label-worthy primary argument: a non-blank string, or an argv array. */
function summarizePrimaryToolArg(input: unknown): string | null {
  if (typeof input === 'string' && input.trim()) {
    return summarizeToolInput(input);
  }
  if (Array.isArray(input) && input.length > 0 && input.every((part) => typeof part === 'string')) {
    return summarizeToolInput(input.join(' '));
  }
  return null;
}

export function formatToolInputPreview(input: unknown): string {
  if (input === null || input === undefined) {
    return '';
  }
  if (typeof input === 'string') {
    return input;
  }
  if (typeof input !== 'object') {
    return String(input);
  }
  try {
    return JSON.stringify(boundedPreviewValue(input, 0, new WeakSet<object>())) ?? '';
  } catch {
    return '';
  }
}

function boundedPreviewValue(value: unknown, depth: number, seen: WeakSet<object>): unknown {
  if (typeof value === 'function') {
    return undefined;
  }
  if (typeof value === 'string') {
    return value.length > MAX_PREVIEW_STRING_INPUT ? `${sliceAtCodeUnitLimit(value, MAX_PREVIEW_STRING_INPUT)}…` : value;
  }
  if (!value || typeof value !== 'object') {
    return value;
  }
  if (seen.has(value)) {
    return '[circular]';
  }
  if (depth >= MAX_PREVIEW_DEPTH) {
    return '[…]';
  }
  seen.add(value);
  if (Array.isArray(value)) {
    const result = value.slice(0, MAX_PREVIEW_COLLECTION_ITEMS).map((item) => boundedPreviewValue(item, depth + 1, seen));
    if (value.length > MAX_PREVIEW_COLLECTION_ITEMS) {
      result.push('…');
    }
    return result;
  }
  const result: Record<string, unknown> = {};
  let count = 0;
  for (const key in value) {
    if (!Object.hasOwn(value, key)) {
      continue;
    }
    if (count >= MAX_PREVIEW_COLLECTION_ITEMS) {
      result['…'] = '…';
      break;
    }
    result[sliceAtCodeUnitLimit(key, MAX_PREVIEW_STRING_INPUT)] = boundedPreviewValue(
      Object.getOwnPropertyDescriptor(value, key)?.value,
      depth + 1,
      seen,
    );
    count += 1;
  }
  return result;
}

// ── input text (native-chat-tool-input-text.ts) ─────────────────────────────

type NativeChatTextInputKey = 'command' | 'cmd' | 'description' | 'url';

export function nativeChatToolInputText(input: unknown, key: NativeChatTextInputKey): string | null {
  let value = input;
  if (typeof value === 'string') {
    const raw = value;
    try {
      value = JSON.parse(value);
    } catch {
      return key === 'command' ? raw : null;
    }
  }
  if (!isToolInputRecord(value)) {
    return null;
  }
  const field = value[key];
  if (typeof field === 'string') {
    return field;
  }
  return (key === 'command' || key === 'cmd') && Array.isArray(field) && field.every((part) => typeof part === 'string')
    ? field.join(' ')
    : null;
}

export function nativeChatFullCommand(input: unknown): string | null {
  const command = nativeChatToolInputText(input, 'command') || nativeChatToolInputText(input, 'cmd');
  return command?.trim() ? unwrapLoginShellCommand(command).trim() : null;
}

/** A string command whose input contains no other fields or argv structure. */
export function nativeChatPlainCommandInput(input: unknown): string | null {
  const normalized = normalizeToolInput(input);
  if (typeof normalized === 'string') {
    return normalized;
  }
  if (!isToolInputRecord(normalized)) {
    return null;
  }
  const keys = Object.keys(normalized);
  if (keys.length !== 1 || (keys[0] !== 'command' && keys[0] !== 'cmd')) {
    return null;
  }
  const command = keys[0] === 'command' ? normalized.command : normalized.cmd;
  return typeof command === 'string' ? command : null;
}

// ── activity (native-chat-tool-activity.ts) ─────────────────────────────────

export const NATIVE_CHAT_TOOL_ACTIVITY_COPY = {
  runningPreview: 'Running {{preview}}',
  runningCommand: 'Running command',
  runningNamedPreview: 'Running {{toolName}} {{preview}}',
  runningNamed: 'Running {{toolName}}',
  /** A run holding only results, whose calls were folded elsewhere. */
  result: 'Result',
  countOne: '1 tool call',
  countN: '{{value0}} tool calls',
  /** Count-neutral failure mark for settled collapsed headers; individual rows retain detail. */
  failedCount: '{{value0}} failed',
  /** Spoken form of the same mark — `1 failed` alone does not say failed what. */
  failedCallsLabel: 'Failed tool calls: {{value0}}',
  /** Calls a stop cut short, counted apart from failures in the same quiet mark. */
  interruptedCount: '{{value0}} interrupted',
  interruptedCallsLabel: 'Interrupted tool calls: {{value0}}',
  /** Orca's components.native-chat.tool.exitCode / .milliseconds fallbacks. */
  exitCode: 'exit {{value0}}',
  milliseconds: '{{value0}}ms',
} as const;

/** Shell-command rows use terminal activity wording/glyphs rather than named-tool presentation. */
export const COMMAND_TOOL_NAMES: ReadonlySet<string> = new Set([
  'bash',
  'shell',
  'powershell',
  'terminal',
  'execute',
  'run_command',
  'run_commands',
  'run_shell_command',
  'shell_command',
  'exec_command',
  'run_terminal_cmd',
  'run_terminal_command',
  'run command', // Fire: Claude Code's label for Bash over its own connection (its bridge's TOOL_LABELS)
]);

export function isCommandToolName(name: string): boolean {
  return COMMAND_TOOL_NAMES.has(name.trim().toLowerCase());
}

/** Tense-free command/tool arguments; the header's own words carry the state. */
export function describeLatestToolCall(call: OrcaToolCall): string {
  const preview = createToolInputDisplay(call.input).label;
  if (isCommandToolName(call.name)) {
    return preview || call.name;
  }
  return preview ? `${call.name} ${preview}` : call.name;
}

/** Newest active call; lifecycle-less calls count only during a known working turn. */
export function selectActiveToolCall(
  calls: readonly OrcaToolCall[],
  { activeTurnIsWorking }: { activeTurnIsWorking?: boolean },
): OrcaToolCall | null {
  if (activeTurnIsWorking === false) {
    return null;
  }
  for (let index = calls.length - 1; index >= 0; index--) {
    const call = calls[index];
    if (call && (call.state === 'running' || (call.state == null && activeTurnIsWorking === true))) {
      return call;
    }
  }
  return null;
}

/** Fallback summary when no per-tool summary is available. */
export function formatToolCallCount(callCount: number): string {
  return callCount === 1
    ? NATIVE_CHAT_TOOL_ACTIVITY_COPY.countOne
    : NATIVE_CHAT_TOOL_ACTIVITY_COPY.countN.replaceAll('{{value0}}', String(callCount));
}

// ── duration and MCP identity (native-chat-tool-identity.ts, native-chat-turn-status.ts) ──

export function formatNativeChatDuration(seconds: number): string {
  const totalSeconds = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0;
  if (totalSeconds < 60) {
    return `${totalSeconds}s`;
  }
  const minutes = Math.floor(totalSeconds / 60);
  const remainingSeconds = totalSeconds % 60;
  if (minutes < 60) {
    return `${minutes}m ${remainingSeconds}s`;
  }
  const hours = Math.floor(minutes / 60);
  return `${hours}h ${minutes % 60}m ${remainingSeconds}s`;
}

export function formatToolDuration(
  durationMs: unknown,
  formatMilliseconds: (value: number) => string = (value) =>
    NATIVE_CHAT_TOOL_ACTIVITY_COPY.milliseconds.replace('{{value0}}', String(value)),
): string | null {
  if (typeof durationMs !== 'number' || !Number.isFinite(durationMs) || durationMs < 0) {
    return null;
  }
  return durationMs < 1000 ? formatMilliseconds(Math.round(durationMs)) : formatNativeChatDuration(durationMs / 1000);
}

/** The line's exit code words ("exit 1"), or null without one. */
export function formatToolExitCode(exitCode: number | null): string | null {
  return exitCode === null ? null : NATIVE_CHAT_TOOL_ACTIVITY_COPY.exitCode.replace('{{value0}}', String(exitCode));
}

/** Only explicit provider identity or the reserved MCP prefix proves a tool is MCP. */
export function mcpToolIdentity(name: string, identity?: OrcaMcpIdentity): OrcaMcpIdentity | null {
  const match = /^mcp__([^\s]+?)__(\S+)$/.exec(name.trim());
  const server = identity?.server ?? match?.[1];
  const tool = identity?.tool ?? match?.[2];
  if (!server || !tool) {
    return null;
  }
  const label = server.replace(/[_-]+/g, ' ');
  return { server: label.charAt(0).toUpperCase() + label.slice(1), tool: tool.replace(/[_-]+/g, ' ') };
}

// ── Orca's browser CLI (orca-browser-cli-commands.ts, orca-cli-invocations.ts) ──

/** The browser CLI's command keys per handler group; only each key's first word is read here. */
const ORCA_BROWSER_CLI_COMMAND_KEYS = {
  'browser-extension': ['extension list', 'extension reload'],
  'browser-identity': ['browser identity get', 'browser identity set'],
  'browser-nav': ['snapshot', 'screenshot', 'goto', 'back', 'reload', 'forward', 'eval', 'scroll', 'wait', 'pdf', 'full-screenshot'],
  'browser-interact': [
    'click', 'dblclick', 'fill', 'type', 'select', 'check', 'uncheck', 'focus', 'clear', 'select-all', 'keypress',
    'hover', 'drag', 'upload', 'scrollintoview', 'get', 'is', 'inserttext', 'mouse move', 'mouse down', 'mouse up',
    'mouse wheel', 'find', 'download', 'highlight',
  ],
  'browser-tab': ['open-url', 'tab list', 'tab show', 'tab current', 'tab switch', 'tab create', 'tab close', 'exec'],
  'browser-profile': [
    'tab profile list', 'tab profile create', 'tab profile delete', 'tab profile set', 'tab profile show',
    'tab profile use-default', 'tab profile clone',
  ],
  'browser-cookie': ['cookie get', 'cookie set', 'cookie delete'],
  'browser-capture': ['intercept enable', 'intercept disable', 'intercept list', 'capture start', 'capture stop', 'console', 'network'],
  'browser-env': [
    'viewport', 'geolocation', 'set device', 'set offline', 'set headers', 'set credentials', 'set media',
    'clipboard read', 'clipboard write', 'dialog accept', 'dialog dismiss',
  ],
  'browser-storage': [
    'storage local get', 'storage local set', 'storage local clear', 'storage session get', 'storage session set',
    'storage session clear',
  ],
} as const satisfies Record<string, readonly string[]>;

const BROWSER_COMMAND_WORDS = new Set<string>(
  Object.values(ORCA_BROWSER_CLI_COMMAND_KEYS).flatMap((keys) => keys.map((key) => key.split(' ')[0]!)),
);
const COMMAND_TOKEN_SCAN_MAX_CHARS = 4096;
// The published launcher names per platform, plus the dev build's.
const ORCA_CLI_BASENAME = /^orca(?:-dev|-ide)?(?:\.cmd|\.exe)?$/i;
const ENV_ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;

function getCommandTokenPathBasename(token: string): string {
  for (let index = token.length - 1; index >= 0; index -= 1) {
    const code = token.charCodeAt(index);
    if (code === 47 || code === 92) {
      return token.slice(index + 1);
    }
  }
  return token;
}

function tokenizeCommandLine(commandLine: string): string[] {
  const tokens: string[] = [];
  let current = '';
  let quote: '"' | "'" | null = null;
  let escaped = false;
  for (let index = 0; index < commandLine.length; index += 1) {
    const char = commandLine[index]!;
    if (escaped) {
      current += char;
      escaped = false;
      continue;
    }
    if (char === '\\' && quote !== "'") {
      const next = commandLine[index + 1];
      if (next && (/\s/.test(next) || next === '"' || next === "'" || next === '\\')) {
        escaped = true;
        continue;
      }
    }
    if ((char === '"' || char === "'") && quote === null) {
      quote = char;
      continue;
    }
    if (quote === char) {
      quote = null;
      continue;
    }
    if (/\s/.test(char) && quote === null) {
      if (current) {
        tokens.push(current);
        current = '';
      }
      continue;
    }
    current += char;
  }
  if (current) {
    tokens.push(current);
  }
  return tokens;
}

/** Splits a command line at `&&`, `||`, `;`, `|` and newlines outside quotes. */
function splitUnquotedSegments(commandLine: string): string[] {
  const segments: string[] = [];
  let current = '';
  let quote: '"' | "'" | null = null;
  for (let index = 0; index < commandLine.length; index += 1) {
    const char = commandLine[index]!;
    if (quote === null && (char === '"' || char === "'")) {
      quote = char;
    } else if (quote === char) {
      quote = null;
    } else if (quote === null && (char === ';' || char === '|' || char === '&' || char === '\n')) {
      segments.push(current);
      current = '';
      continue;
    }
    current += char;
  }
  segments.push(current);
  return segments;
}

/** The arguments of each `orca ...` a shell command line runs, in order. */
function orcaCliInvocations(command: string): string[][] {
  const invocations: string[][] = [];
  for (const segment of splitUnquotedSegments(command.slice(0, COMMAND_TOKEN_SCAN_MAX_CHARS))) {
    const tokens = tokenizeCommandLine(segment);
    let index = 0;
    while (index < tokens.length && ENV_ASSIGNMENT.test(tokens[index]!)) {
      index += 1;
    }
    const binary = tokens[index];
    if (binary !== undefined && ORCA_CLI_BASENAME.test(getCommandTokenPathBasename(binary))) {
      invocations.push(tokens.slice(index + 1));
    }
  }
  return invocations;
}

/** Whether a shell command line runs one of Orca's browser commands. */
export function runsOrcaBrowserCommandLine(command: string): boolean {
  return orcaCliInvocations(command).some((invocation) => BROWSER_COMMAND_WORDS.has(invocation[0] ?? ''));
}

// ── categories and glyphs (native-chat-tool-icon.ts) ────────────────────────

export type NativeChatToolCategory =
  | 'read'
  | 'search'
  | 'listFiles'
  /** A shell command that ran unclassified — Codex's own word for one. */
  | 'unknown'
  | 'fileChange'
  | 'webSearch'
  /** A shell command that drove Orca's browser through its CLI. */
  | 'browser'
  | 'mcpToolCall'
  | 'subAgentActivity'
  | 'todoList'
  /** Outside this vocabulary; distinct from unknown, which specifically means an unclassified shell command. */
  | 'other';

/** Orca's lucide ids; the component maps each to its Phosphor glyph. */
export type NativeChatToolIconName =
  | 'eye'
  | 'search'
  | 'folder'
  | 'square-terminal'
  | 'pencil'
  | 'globe'
  | 'plug'
  | 'bot'
  | 'list-checks'
  | 'wrench'
  /** Pending-question glyph shares the aligned slot but names no tool category. */
  | 'message-square-more'
  /** The reasoning row's glyph, carried for the same aligned slot; it names no tool category. */
  | 'brain';

export const NATIVE_CHAT_TOOL_ICON_NAMES: Record<NativeChatToolCategory, NativeChatToolIconName> = {
  read: 'eye',
  search: 'search',
  listFiles: 'folder',
  unknown: 'square-terminal',
  fileChange: 'pencil',
  webSearch: 'globe',
  browser: 'globe',
  mcpToolCall: 'plug',
  subAgentActivity: 'bot',
  todoList: 'list-checks',
  other: 'wrench',
};

/** Classify rendered row words, not protocol types. A Map avoids inherited keys such as __proto__. */
const CATEGORY_BY_ROW_WORD = new Map<string, NativeChatToolCategory>([
  // Codex's classified shell rows.
  ['read', 'read'],
  ['search', 'search'],
  ['list', 'listFiles'],
  ['exec', 'unknown'],
  ['local_shell', 'unknown'],
  // Codex Diff is a projection, absent from input-carrying edit-tool names.
  ['diff', 'fileChange'],
  // Claude's tool names, which its lane renders verbatim.
  ['grep', 'search'],
  ['glob', 'search'],
  ['task', 'subAgentActivity'],
  // Claude's transcript alias of Task.
  ['agent', 'subAgentActivity'],
  ['webfetch', 'webSearch'],
  ['todowrite', 'todoList'],
  ['update_plan', 'todoList'],
  ['web search', 'webSearch'],
  ['websearch', 'webSearch'],
  ['web_search', 'webSearch'],
]);

export const EDIT_TOOL_NAMES: ReadonlySet<string> = new Set(['Edit', 'MultiEdit', 'Write', 'str_replace', 'apply_patch']);
const EDIT_ROW_WORDS = new Set([...EDIT_TOOL_NAMES].map((name) => name.toLowerCase()));

/** MCP tools arrive as `mcp__<server>__<tool>`, so only the prefix identifies one. */
const MCP_TOOL_PREFIX = 'mcp__';

export type NativeChatToolCategoryCall = Pick<OrcaToolCall, 'name' | 'mcpIdentity' | 'input'>;

// A run's header, icon and rows all classify the same call on every render; parse it once.
const browserCommandByInput = new WeakMap<object, boolean>();

function runsOrcaBrowserCommand(input: unknown): boolean {
  const cached = input !== null && typeof input === 'object' ? browserCommandByInput.get(input) : undefined;
  if (cached !== undefined) {
    return cached;
  }
  const command = nativeChatFullCommand(input);
  const runs = command !== null && runsOrcaBrowserCommandLine(command);
  if (input !== null && typeof input === 'object') {
    browserCommandByInput.set(input, runs);
  }
  return runs;
}

/** The category a row word names, or null for a word this vocabulary doesn't model yet. A command tool's
 *  input can narrow it to `browser`. */
export function nativeChatToolCategory(
  rowWord: string,
  mcpIdentity?: OrcaMcpIdentity,
  input?: unknown,
): NativeChatToolCategory | null {
  const word = rowWord.trim().toLowerCase();
  if (word.startsWith(MCP_TOOL_PREFIX) || mcpToolIdentity(rowWord, mcpIdentity) !== null) {
    return 'mcpToolCall';
  }
  // Commands can carry patches without applying them; command identity takes precedence over edit vocabulary.
  if (isCommandToolName(word)) {
    return runsOrcaBrowserCommand(input) ? 'browser' : 'unknown';
  }
  return CATEGORY_BY_ROW_WORD.get(word) ?? (EDIT_ROW_WORDS.has(word) ? 'fileChange' : null);
}

/** Unknown words keep the generic aligned glyph. */
export function nativeChatToolIconName(
  rowWord: string,
  mcpIdentity?: OrcaMcpIdentity,
  input?: unknown,
): NativeChatToolIconName {
  return NATIVE_CHAT_TOOL_ICON_NAMES[nativeChatToolCategory(rowWord, mcpIdentity, input) ?? 'other'];
}

/** Use a category only when every call shares it; mixed/empty runs return null. */
export function nativeChatToolRunCategory(calls: readonly NativeChatToolCategoryCall[]): NativeChatToolCategory | null {
  let shared: NativeChatToolCategory | null = null;
  for (const call of calls) {
    const category = nativeChatToolCategory(call.name, call.mcpIdentity, call.input) ?? 'other';
    if (shared !== null && shared !== category) {
      return null;
    }
    shared = category;
  }
  return shared;
}

/** Shared-category glyph, generic for mixed runs, or null for empty headers. */
export function nativeChatToolRunIconName(calls: readonly NativeChatToolCategoryCall[]): NativeChatToolIconName | null {
  if (calls.length === 0) {
    return null;
  }
  return NATIVE_CHAT_TOOL_ICON_NAMES[nativeChatToolRunCategory(calls) ?? 'other'];
}

// ── the run's sentence (native-chat-tool-run-sentence.ts) ───────────────────

/** Shared singular/plural category copy. */
export const NATIVE_CHAT_TOOL_RUN_SENTENCE_COPY: Record<NativeChatToolCategory, { one: string; many: string }> = {
  read: { one: 'Read 1 file', many: 'Read {{value0}} files' },
  search: { one: 'Searched 1 time', many: 'Searched {{value0}} times' },
  listFiles: { one: 'Listed 1 directory', many: 'Listed {{value0}} directories' },
  unknown: { one: 'Ran 1 command', many: 'Ran {{value0}} commands' },
  fileChange: { one: 'Edited 1 file', many: 'Edited {{value0}} files' },
  webSearch: { one: 'Searched the web 1 time', many: 'Searched the web {{value0}} times' },
  browser: { one: 'Used the browser', many: 'Used the browser {{value0}} times' },
  mcpToolCall: { one: 'Used 1 integration', many: 'Used {{value0}} integrations' },
  subAgentActivity: { one: 'Ran 1 agent', many: 'Ran {{value0}} agents' },
  todoList: { one: 'Updated the plan', many: 'Updated the plan {{value0}} times' },
  other: { one: 'Used 1 tool', many: 'Used {{value0}} tools' },
};

/** Live clauses mirror settled shape so status updates change text in place. */
export const NATIVE_CHAT_TOOL_RUN_LIVE_SENTENCE_COPY: Record<NativeChatToolCategory, { one: string; many: string }> = {
  read: { one: 'Reading 1 file', many: 'Reading {{value0}} files' },
  search: { one: 'Searching 1 time', many: 'Searching {{value0}} times' },
  listFiles: { one: 'Listing 1 directory', many: 'Listing {{value0}} directories' },
  unknown: { one: 'Running 1 command', many: 'Running {{value0}} commands' },
  fileChange: { one: 'Editing 1 file', many: 'Editing {{value0}} files' },
  webSearch: { one: 'Searching the web 1 time', many: 'Searching the web {{value0}} times' },
  browser: { one: 'Using the browser', many: 'Using the browser {{value0}} times' },
  mcpToolCall: { one: 'Using 1 integration', many: 'Using {{value0}} integrations' },
  subAgentActivity: { one: 'Running 1 agent', many: 'Running {{value0}} agents' },
  todoList: { one: 'Updating the plan', many: 'Updating the plan {{value0}} times' },
  other: { one: 'Using 1 tool', many: 'Using {{value0}} tools' },
};

export const NATIVE_CHAT_TOOL_RUN_SENTENCE_JOINERS = {
  /** Exactly two clauses. */
  pair: '{{value0}} and {{value1}}',
  /** Three or more: everything but the last, joined by separator, then the last. */
  list: '{{value0}}, and {{value1}}',
  separator: ', ',
} as const;

export type NativeChatToolRunClause = { category: NativeChatToolCategory; count: number };

/** Count categories in first-use order so the sentence follows the work, not count ranking. */
export function nativeChatToolRunClauses(calls: readonly NativeChatToolCategoryCall[]): NativeChatToolRunClause[] {
  const counts = new Map<NativeChatToolCategory, number>();
  for (const call of calls) {
    const category = nativeChatToolCategory(call.name, call.mcpIdentity, call.input) ?? 'other';
    counts.set(category, (counts.get(category) ?? 0) + 1);
  }
  return [...counts].map(([category, count]) => ({ category, count }));
}

function fill(template: string, values: readonly string[]): string {
  return values.reduce((text, value, index) => text.replaceAll(`{{value${index}}}`, value), template);
}

/** Capitalize only the first clause; lowercase later first characters while preserving internal acronyms. */
export function joinNativeChatToolRunClauses(clauses: readonly string[]): string {
  const continued = clauses.map((clause, index) =>
    index === 0 || clause.length === 0 ? clause : `${clause[0]!.toLocaleLowerCase()}${clause.slice(1)}`,
  );
  if (continued.length === 0) {
    return '';
  }
  if (continued.length === 1) {
    return continued[0]!;
  }
  if (continued.length === 2) {
    return fill(NATIVE_CHAT_TOOL_RUN_SENTENCE_JOINERS.pair, [continued[0]!, continued[1]!]);
  }
  return fill(NATIVE_CHAT_TOOL_RUN_SENTENCE_JOINERS.list, [
    continued.slice(0, -1).join(NATIVE_CHAT_TOOL_RUN_SENTENCE_JOINERS.separator),
    continued.at(-1) ?? '',
  ]);
}

function sentenceClause(category: NativeChatToolCategory, count: number, live: boolean): string {
  const copy = (live ? NATIVE_CHAT_TOOL_RUN_LIVE_SENTENCE_COPY : NATIVE_CHAT_TOOL_RUN_SENTENCE_COPY)[category];
  return count === 1 ? copy.one : fill(copy.many, [String(count)]);
}

/**
 * The one line a run reads as: past tense once settled, present while live. A settled lone call with a
 * command shows the command itself. With no calls, Orca's fallback: "N tool calls".
 */
export function nativeChatToolRunSentence(calls: readonly OrcaToolCall[], { live = false }: { live?: boolean } = {}): string {
  if (calls.length === 0) {
    return formatToolCallCount(0);
  }
  // Settled lone shell calls show their command instead of Ran 1 command. While live, commands stay in the
  // adjacent preview; keep header shape stable when another call arrives.
  if (calls.length === 1 && !live) {
    const command = toolInputCommand(calls[0]!.input);
    if (command !== null && command.length > 0) {
      return command;
    }
  }
  const sentence = joinNativeChatToolRunClauses(
    nativeChatToolRunClauses(calls).map(({ category, count }) => sentenceClause(category, count, live)),
  );
  return sentence || formatToolCallCount(calls.length);
}

// ── one line's words (native-chat-tool-line-label.ts, native-chat-tool-line-view.ts) ──

/** Shared tool verbs (Orca's English record). */
export const NATIVE_CHAT_TOOL_ROW_VERB_COPY = {
  running: 'Running',
  ran: 'Ran',
  reading: 'Reading',
  read: 'Read',
  triedRead: 'Tried to read',
  editing: 'Editing',
  edited: 'Edited',
  triedEdit: 'Tried to edit',
  added: 'Added',
  deleted: 'Deleted',
  renamed: 'Renamed',
  subagent: 'Subagent',
  searching: 'Searching',
  searched: 'Searched',
  triedSearch: 'Tried to search',
  listing: 'Listing',
  listed: 'Listed',
  triedList: 'Tried to list',
  fetching: 'Fetching',
  fetched: 'Fetched',
  triedFetch: 'Tried to fetch',
  searchingWeb: 'Searching the web',
  searchedWeb: 'Searched the web',
  triedSearchWeb: 'Tried to search the web',
} as const;

export type NativeChatToolRowVerb = keyof typeof NATIVE_CHAT_TOOL_ROW_VERB_COPY;

export type NativeChatToolLineLabel = {
  verb: NativeChatToolRowVerb | null;
  target: string;
  title: string;
  command: boolean;
  filePath: string | null;
  /** The whole command a command row ran; null when its input names none. */
  fullCommand: string | null;
  /** The whole command, when the row had to shorten it. */
  commandDetail: string | null;
};

/** The English word for a verb key. */
export function nativeChatToolRowVerb(verb: NativeChatToolRowVerb): string {
  return NATIVE_CHAT_TOOL_ROW_VERB_COPY[verb];
}

function phaseVerb<T extends NativeChatToolRowVerb>(
  phase: { running: boolean; completed: boolean; failed: boolean },
  verbs: { running: T; completed: T; failed: T },
): T | null {
  if (phase.running) {
    return verbs.running;
  }
  if (phase.completed) {
    return verbs.completed;
  }
  return phase.failed ? verbs.failed : null;
}

const FILE_COUNT_PATH = /^\d+ files?$/;

/** What a tool row says: the verb for its category and state, and the target it names. */
export function nativeChatToolLineLabel(call: OrcaToolCall): NativeChatToolLineLabel {
  const result = resultOf(call);
  const display = createToolInputDisplay(call.input);
  const category = nativeChatToolCategory(call.name, call.mcpIdentity);
  const command = category === 'unknown';
  const running = call.state === 'running';
  const completed = call.state !== 'failed' && !result?.isError && (call.state === 'completed' || result !== undefined);
  const failed = call.state === 'failed' || result?.isError === true;
  const phase = { running, completed, failed };
  let fullCommand: string | null = null;
  let commandDetail: string | null = null;
  let verb: NativeChatToolRowVerb | null = null;
  let target = display.label;
  let title = display.filePath ?? target;
  // Only reads/edits target files; Codex Diff's "N files" summary names no openable path.
  const filePath =
    (category === 'read' || category === 'fileChange') &&
    display.filePath !== null &&
    !(call.name === 'Diff' && FILE_COUNT_PATH.test(display.filePath))
      ? display.filePath
      : null;

  if (command) {
    fullCommand = nativeChatFullCommand(call.input);
    target = fullCommand === null ? target : summarizeToolInput(fullCommand);
    title = fullCommand ?? target;
    if (fullCommand !== null) {
      const plainCommand = nativeChatPlainCommandInput(call.input);
      if (plainCommand?.trim() === fullCommand) {
        commandDetail = plainCommand === target ? null : plainCommand;
      }
    }
    if (running) {
      verb = 'running';
    } else if (completed || result !== undefined || call.exitCode !== null) {
      verb = 'ran';
    }
  } else if (category === 'read' || category === 'fileChange') {
    const read = category === 'read';
    if (running) {
      verb = read ? 'reading' : 'editing';
    } else if (failed) {
      verb = read ? 'triedRead' : 'triedEdit';
    } else if (completed) {
      verb = read ? 'read' : 'edited';
    }
    target = filePath?.split(/[\\/]/).findLast((part) => part.length > 0) ?? target;
  } else if (category === 'subAgentActivity') {
    verb = 'subagent';
    target = nativeChatToolInputText(call.input, 'description') ?? target;
    title = target;
  } else if (category === 'search') {
    verb = phaseVerb(phase, { running: 'searching', completed: 'searched', failed: 'triedSearch' });
  } else if (category === 'listFiles') {
    verb = phaseVerb(phase, { running: 'listing', completed: 'listed', failed: 'triedList' });
  } else if (category === 'webSearch') {
    if (call.name.trim().toLowerCase() === 'webfetch') {
      const url = nativeChatToolInputText(call.input, 'url') ?? target;
      target = url.replace(/^[a-z][a-z\d+.-]*:\/\//i, '');
      title = url;
      verb = phaseVerb(phase, { running: 'fetching', completed: 'fetched', failed: 'triedFetch' });
    } else {
      verb = phaseVerb(phase, { running: 'searchingWeb', completed: 'searchedWeb', failed: 'triedSearchWeb' });
    }
  }
  return { verb, target, title, command, filePath, fullCommand, commandDetail };
}

export type NativeChatToolLineView = {
  label: NativeChatToolLineLabel;
  failed: boolean;
  /** What the line opens to. Here only a shortened command: the output never reaches the page. */
  hasDetail: boolean;
};

export function nativeChatToolLineView(call: OrcaToolCall): NativeChatToolLineView {
  const label = nativeChatToolLineLabel(call);
  // A call the reader stopped was cut short, not failed.
  const lifecycle = agentJournalToolCallLifecycle(call);
  const failed = lifecycle === 'failed' || (lifecycle !== 'interrupted' && resultOf(call)?.isError === true);
  return { label, failed, hasDetail: label.commandDetail != null };
}

// ── asks (native-chat-ask-row.ts, agent-question-answered-intent.ts) ────────

export const NATIVE_CHAT_ASK_ROW_COPY = {
  awaiting: 'Awaiting user input:',
  awaitingUnnamed: 'Awaiting user input',
  asked: 'Asked:',
  questionCount: '{{value0}} questions',
  questionCountOne: '1 question',
} as const;

const CODEX_ASYNC_QUESTION_TOOL = 'request_user_input_async';

/** The ask-the-user tool across agents: Claude's AskUserQuestion, ask_user_question, request_user_input. */
export function isAskUserQuestionTool(toolName: string | undefined): boolean {
  const normalized = toolName?.replaceAll(/[^a-z0-9]/gi, '').toLowerCase();
  return normalized === 'askuserquestion' || normalized === 'requestuserinput';
}

export function isNativeChatAskCall(call: Pick<OrcaToolCall, 'name' | 'state'>): boolean {
  return call.state !== 'failed' && (isAskUserQuestionTool(call.name) || call.name === CODEX_ASYNC_QUESTION_TOOL);
}

export type NativeChatAskRowSubject = { kind: 'question'; text: string } | { kind: 'questions'; questions: string[] };

/** The questions an ask's input names (Orca's parseAskFromToolInput, its question words only). */
function askCallQuestions(call: OrcaToolCall): string[] {
  const input = normalizeToolInput(call.input);
  if (!isToolInputRecord(input)) {
    return [];
  }
  const entries = Array.isArray(input.questions) ? input.questions : [input];
  return entries
    .map((entry) => (entry && typeof entry === 'object' ? (entry as Record<string, unknown>).question : null))
    .filter((text): text is string => typeof text === 'string')
    .map((text) => text.trim())
    .filter((text) => text.length > 0);
}

/** One subject per whole prompt; grouped prompts show their count rather than only the first question. */
export function nativeChatAskRunSubject(calls: readonly OrcaToolCall[]): NativeChatAskRowSubject | null {
  const questions = calls.filter(isNativeChatAskCall).flatMap(askCallQuestions);
  if (questions.length === 0) {
    return null;
  }
  if (questions.length > 1) {
    return { kind: 'questions', questions };
  }
  return { kind: 'question', text: questions[0]! };
}

// ── the run's header (native-chat-tool-run-outcome.ts, native-chat-tool-run-header.ts) ──

export type NativeChatToolRunOutcome = {
  failedCallCount: number;
  /** Calls a stop or the session's end cut short: neither a failure nor a success. */
  interruptedCallCount: number;
  succeeded: boolean;
};

/** Success requires settled calls without failure or interruption. */
export function nativeChatToolRunOutcome(
  calls: readonly OrcaToolCall[],
  { activeTurnIsWorking }: { activeTurnIsWorking?: boolean },
): NativeChatToolRunOutcome {
  let failedStateCount = 0;
  let interruptedCallCount = 0;
  let errorResultCount = 0;
  let hasRunningCall = false;
  for (const call of calls) {
    const lifecycle = agentJournalToolCallLifecycle(call);
    failedStateCount += lifecycle === 'failed' ? 1 : 0;
    interruptedCallCount += lifecycle === 'interrupted' ? 1 : 0;
    hasRunningCall ||= lifecycle === 'running';
    errorResultCount += resultOf(call)?.isError === true ? 1 : 0;
  }
  // Structured lanes carry both signals for one failure; legacy lanes carry only the result.
  const failedCallCount = Math.max(failedStateCount, errorResultCount);
  return {
    failedCallCount,
    interruptedCallCount,
    succeeded:
      selectActiveToolCall(calls, { activeTurnIsWorking }) === null &&
      !hasRunningCall &&
      failedCallCount === 0 &&
      interruptedCallCount === 0,
  };
}

export type NativeChatToolRunHeader = NativeChatToolRunOutcome & {
  asks: OrcaToolCall[];
  /** Calls the header summarizes: asks render as their own row. */
  work: OrcaToolCall[];
  askIsActive: boolean;
  live: boolean;
  callCount: number;
  sentence: string;
  latestCallLabel: string | null;
  iconName: NativeChatToolIconName | null;
};

export function nativeChatToolRunHeader(
  calls: readonly OrcaToolCall[],
  context: { activeTurnIsWorking?: boolean; trailing?: boolean; askPending?: boolean } = {},
): NativeChatToolRunHeader {
  const { activeTurnIsWorking, trailing } = context;
  const asks = calls.filter(isNativeChatAskCall);
  const unansweredAsks = asks.filter((call) => resultOf(call) === undefined);
  const work = calls.filter((call) => !isNativeChatAskCall(call));
  const askIsActive = context.askPending === true || selectActiveToolCall(unansweredAsks, { activeTurnIsWorking }) !== null;
  // Keep the trailing run live between calls; without a running unblocked turn, fall back to call state.
  const live =
    activeTurnIsWorking === true && !askIsActive
      ? trailing !== false
      : selectActiveToolCall(work, { activeTurnIsWorking }) !== null;
  // Keep the latest call named between calls, even if it finished within one frame.
  const latestCall = live ? work.at(-1) : undefined;
  return {
    ...nativeChatToolRunOutcome(work, { activeTurnIsWorking }),
    asks,
    work,
    askIsActive,
    live,
    callCount: work.length,
    sentence: nativeChatToolRunSentence(work, { live }),
    latestCallLabel: latestCall ? describeLatestToolCall(latestCall) : null,
    // Whole-run category; completion state belongs to the trailing mark.
    iconName: nativeChatToolRunIconName(work),
  };
}

// ── thoughts (native-chat-reasoning-row.ts) ─────────────────────────────────

export function isReasoningItem(item: ItemView): boolean {
  const body = bodyOf(item);
  return body ? body.kind === 'message' && body.role === 'reasoning' : item.kind === 'message' && item.role === 'reasoning';
}

/** A message item's words: its Orca text blocks, else the server's text. */
export function orcaItemText(item: ItemView): string {
  const blocks = bodyOf(item)?.blocks;
  if (Array.isArray(blocks)) {
    return blocks
      .map((block) =>
        block && typeof block === 'object' && (block as Record<string, unknown>).type === 'text'
          ? String((block as Record<string, unknown>).text ?? '')
          : '',
      )
      .join('');
  }
  return item.text ?? '';
}

/** A reasoning row's lifecycle: absent means unknown; a state this build cannot name reads as completed. */
function reasoningState(item: ItemView): 'running' | 'completed' | undefined {
  const state = bodyOf(item)?.state;
  if (state === undefined || state === null) return undefined;
  return state === 'running' ? 'running' : 'completed';
}

export type NativeChatReasoningHeadline = { kind: 'reasoning' } | { kind: 'thought' } | { kind: 'thoughtFor'; duration: string };

/** `live`: the row is drawn inside its working turn. */
export function nativeChatReasoningHeadline(item: ItemView, { live }: { live: boolean }): NativeChatReasoningHeadline {
  const state = reasoningState(item);
  // Not ended yet, so it claims no past tense.
  if (state === undefined || (live && state !== 'completed')) {
    return { kind: 'reasoning' };
  }
  const completedAt = nonNegative(bodyOf(item)?.completedAt);
  const timestamp = nonNegative(item.orca?.observedAt) ?? nonNegative(item.observedAt);
  // An open row in a turn that is no longer live ended unseen, so it claims no duration.
  if (state !== 'completed' || completedAt === null || timestamp === null) {
    return { kind: 'thought' };
  }
  return { kind: 'thoughtFor', duration: formatNativeChatDuration(Math.max(1, (completedAt - timestamp) / 1000)) };
}

export function nativeChatReasoningHeadlineText(headline: NativeChatReasoningHeadline): string {
  return headline.kind === 'thoughtFor' ? `Thought for ${headline.duration}` : headline.kind === 'thought' ? 'Thought' : 'Reasoning';
}

// ── the run's members (native-chat-work-run.ts, native-chat-transcript-work-runs.ts) ──

/** `lead`: the agent's words with calls folded under them, which may head a run but never join one. */
export type NativeChatWorkRunMember = 'lead' | 'tool' | 'thought';

/** One row of a transcript as the run boundaries read it. */
export type NativeChatWorkRunRow = {
  /** What the row adds to a run; null ends one. */
  member: NativeChatWorkRunMember | null;
  /** False for a row that draws nothing: it neither joins nor ends a run. */
  draws: boolean;
  /** Runs never cross a scope (a turn, a subagent's section), drawn or not. */
  scope: string | undefined;
};

/** Derive ascending run-member indexes: at least two members and one call. A lead can head but never join. */
export function nativeChatWorkRunSpans(rows: readonly NativeChatWorkRunRow[]): number[][] {
  const spans: number[][] = [];
  let open: number[] = [];
  let hasCall = false;
  let scope: string | undefined;
  const close = (): void => {
    if (open.length > 1 && hasCall) {
      spans.push(open);
    }
    open = [];
    hasCall = false;
  };
  for (const [index, row] of rows.entries()) {
    if (open.length > 0 && row.scope !== scope) {
      close();
    }
    if (!row.draws) {
      continue;
    }
    if (row.member === null || row.member === 'lead') {
      close();
    }
    if (row.member === null) {
      continue;
    }
    if (open.length === 0) {
      scope = row.scope;
    }
    open.push(index);
    hasCall ||= row.member !== 'thought';
  }
  close();
  return spans;
}

function hasDrawnWords(item: ItemView): boolean {
  const blocks = bodyOf(item)?.blocks;
  if (!Array.isArray(blocks)) {
    return (item.text ?? '').length > 0;
  }
  return blocks.some((block) => {
    if (!block || typeof block !== 'object') return false;
    const value = block as Record<string, unknown>;
    return (value.type === 'text' && typeof value.text === 'string' && value.text.length > 0) || value.type === 'image-ref' || value.type === 'tool-call';
  });
}

/** Whether Orca draws a transcript row for this item (its projection, then nativeChatRowRendersContent). */
export function orcaItemDraws(item: ItemView): boolean {
  const body = bodyOf(item);
  const kind = body ? body.kind : item.kind;
  if (kind === 'tool-call' || kind === 'diff') {
    return true;
  }
  if (kind === 'message') {
    return hasDrawnWords(item);
  }
  if (kind === 'approval' || kind === 'question') {
    // A pending prompt is its own card, not a transcript row.
    const resolution = body?.resolution;
    const state =
      resolution && typeof resolution === 'object' ? (resolution as Record<string, unknown>).state : item.approval?.state;
    return (state ?? 'pending') !== 'pending';
  }
  if (kind === 'status') {
    // Turn lifecycle records are timing only.
    return !body?.turnLifecycle;
  }
  // Turn records, agent starts and handoffs, and kinds from a newer host draw no row.
  return false;
}

/**
 * What a drawn item adds to a run. Only plain tool activity and ended thoughts join; questions, notices,
 * prose and live thinking keep separate rows. `working` is the item's turn's liveness.
 */
export function orcaWorkRunMember(item: ItemView, working: boolean | undefined): NativeChatWorkRunMember | null {
  if (isReasoningItem(item)) {
    // Live thinking stays separate; ended thoughts join runs.
    return working !== false && reasoningState(item) === 'running' ? null : 'thought';
  }
  const call = toolCallFromItem(item);
  if (!call || isNativeChatAskCall(call)) {
    return null;
  }
  return 'tool';
}

/** Runs never cross a turn or a subagent. */
export function orcaWorkRunScope(item: ItemView): string {
  const turn = item.turnItemId ?? item.orca?.turnScope?.turnItemId ?? '';
  return `${item.orca?.agentId ?? ''}:${turn}`;
}

export type WorkRunSegment = { kind: 'run'; items: ItemView[] } | { kind: 'item'; item: ItemView };

/** A turn's liveness from its own turn item, when the list holds it. */
function turnWorking(items: readonly ItemView[]): boolean | undefined {
  const turn = items.find((item) => item.kind === 'turn' || bodyOf(item)?.kind === 'turn');
  if (!turn) return undefined;
  const state = turn.turn?.state ?? str(bodyOf(turn)?.state);
  const outcome = turn.turn?.outcome ?? str(bodyOf(turn)?.outcome);
  return state === 'running' && !outcome;
}

/**
 * One turn's rows, in order, grouped by Orca's work-run rules: consecutive tool calls and ended thoughts
 * join one run (at least two members, at least one call); any other drawn row (prose, a notice, a
 * question, a live thought, another turn's or subagent's row) ends it; rows that draw nothing neither join
 * nor end one. A run's items reach from its first member to its last, so undrawn rows between them ride
 * along (OrcaToolRun ignores them). A lone call that joins nothing is a run of one, which Orca draws the
 * same way. Everything else is an item.
 */
export function workRunSegments(items: readonly ItemView[], options: { working?: boolean } = {}): WorkRunSegment[] {
  const working = options.working ?? turnWorking(items);
  const drawn: number[] = [];
  const rows: NativeChatWorkRunRow[] = [];
  items.forEach((item, index) => {
    if (!orcaItemDraws(item)) return;
    drawn.push(index);
    rows.push({ member: orcaWorkRunMember(item, working), draws: true, scope: orcaWorkRunScope(item) });
  });
  const runEnd = new Map<number, number>();
  for (const span of nativeChatWorkRunSpans(rows)) {
    runEnd.set(drawn[span[0]!]!, drawn[span.at(-1)!]!);
  }
  const isTool = new Set(drawn.filter((index, row) => rows[row]!.member === 'tool'));
  const segments: WorkRunSegment[] = [];
  for (let index = 0; index < items.length; index += 1) {
    const end = runEnd.get(index);
    if (end !== undefined) {
      segments.push({ kind: 'run', items: items.slice(index, end + 1) });
      index = end;
    } else if (isTool.has(index)) {
      segments.push({ kind: 'run', items: [items[index]!] });
    } else {
      segments.push({ kind: 'item', item: items[index]! });
    }
  }
  return segments;
}
