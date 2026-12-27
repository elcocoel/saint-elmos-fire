// Fire host file: what an agent's edit changed, as Fire's one diff model.
//
// Orca draws each finished edit as a line in its tool run ("Edited greet.py +2 −2") that opens to its diff, and sums a
// turn's edits in a "N changed files +a −d" card under the reply (stablyai/orca @ ccd4592,
// src/shared/native-chat/tools/native-chat-turn-diffs.ts, MIT License, Copyright (c) 2026 Lovecast Inc.;
// THIRD-PARTY-NOTICES.md). Here the edits are read into the lifted diff model (shared/transcript-widgets/diff.ts), so
// Fire's own DiffView draws them, as it does in Source Control:
//   - a Codex Diff item: its unified patch (`orca.body.patch.head`); the engine keeps only the head of a long one;
//   - Claude Code's Edit, MultiEdit and Write calls: their recorded input (old and new text, or the whole content);
//     the input reaches the page capped, so a cut one is partial until the full input is read.
// Pure: no React, no DOM.
import { normalizeDiff, normalizeTextDiff, type DiffFile, type NormalizedDiff } from '@/shared/transcript-widgets/diff';
import type { ItemView } from '@elmo/orca-client/companion-api';
import { readOrcaToolInput, toolCallFromItem, type OrcaToolCall, type OrcaToolInput } from './native-chat-tool-run';

/** One edit's diff, and what is missing from it. */
export type OrcaEditDiff = Readonly<{
  path: string;
  diff: NormalizedDiff;
  /** The page holds only part of the edit (a patch's head, a cut input). */
  partial: boolean;
  /** What to read in full to complete it: the item's patch or the call's input. */
  full: 'patch' | 'input' | null;
}>;

const EDIT_INPUT_TOOLS = new Set(['Edit', 'MultiEdit', 'Write']);

const str = (value: unknown): string | null => (typeof value === 'string' ? value : null);

function inputObject(input: OrcaToolInput): Readonly<Record<string, unknown>> | null {
  return input && typeof input === 'object' && !Array.isArray(input) ? (input as Record<string, unknown>) : null;
}

/** Old and new text as one diff: three lines of context, the same model Source Control uses. */
function textDiff(path: string, before: string, after: string): NormalizedDiff {
  return normalizeTextDiff(path, before, after) ?? normalizeDiff({ path, oldText: before, newText: after });
}

function joined(path: string, parts: readonly NormalizedDiff[]): NormalizedDiff {
  const lines = parts.flatMap((part) => part.files.flatMap((file) => file.lines));
  const adds = parts.reduce((sum, part) => sum + part.adds, 0);
  const dels = parts.reduce((sum, part) => sum + part.dels, 0);
  return { files: lines.length ? [{ path, lines, adds, dels }] : [], adds, dels };
}

/** An Edit, MultiEdit or Write call's diff from its input object; null when it names no file. */
export function editDiffFromInput(name: string, input: OrcaToolInput, truncated: boolean): OrcaEditDiff | null {
  const value = inputObject(input);
  const path = value ? str(value.file_path) ?? str(value.path) : null;
  if (!value || !path) return null;
  let diff: NormalizedDiff | null = null;
  if (name === 'Write') {
    const content = str(value.content);
    if (content !== null) diff = textDiff(path, '', content);
  } else if (name === 'Edit') {
    const before = str(value.old_string);
    const after = str(value.new_string);
    if (after !== null) diff = textDiff(path, before ?? '', after);
  } else if (name === 'MultiEdit' && Array.isArray(value.edits)) {
    const parts = value.edits.flatMap((edit): NormalizedDiff[] => {
      const entry = edit && typeof edit === 'object' ? (edit as Record<string, unknown>) : null;
      const after = entry ? str(entry.new_string) : null;
      return entry && after !== null ? [textDiff(path, str(entry.old_string) ?? '', after)] : [];
    });
    if (parts.length) diff = joined(path, parts);
  }
  if (!diff || diff.files.length === 0) {
    // Cut before its new text arrived: nothing to draw yet, but the full input has it.
    return truncated ? { path, diff: { files: [], adds: 0, dels: 0 }, partial: true, full: 'input' } : null;
  }
  return { path, diff, partial: truncated, full: truncated ? 'input' : null };
}

/** A unified patch's diff. */
export function editDiffFromPatch(path: string, patch: string, truncated: boolean): OrcaEditDiff | null {
  const diff = normalizeDiff({ path, newText: patch });
  // One file's patch keeps the item's own path (its headers say a/… and b/…).
  const files: DiffFile[] = diff.files.length === 1 ? [{ ...diff.files[0]!, path }] : diff.files;
  if (files.length === 0) return null;
  return { path, diff: { ...diff, files }, partial: truncated, full: truncated ? 'patch' : null };
}

/** A file a pending request would change, as the engine sends it on the request (`orca.body.changes`). */
export type PlannedChange = Readonly<{ path: string; patch: Readonly<{ head: string; truncated: boolean }> }>;

/** What a pending request would change; empty when its app didn't say. */
export function plannedChanges(items: readonly ItemView[], requestId: string | undefined): readonly PlannedChange[] {
  const item = requestId === undefined ? undefined : items.findLast((entry) => entry.itemId === requestId);
  const changes = item?.orca?.body.changes;
  return Array.isArray(changes) ? (changes as PlannedChange[]) : NO_CHANGES;
}
const NO_CHANGES: readonly PlannedChange[] = [];

/** The plan a pending request waits with (`subject`, as Orca's journal names it; Fire's engine writes the same for its
 *  other apps), or null for any other request. */
export function pendingPlan(items: readonly ItemView[], requestId: string | undefined): string | null {
  const item = requestId === undefined ? undefined : items.findLast((entry) => entry.itemId === requestId);
  const subject = item?.orca?.body.subject as { kind?: unknown; text?: unknown } | undefined;
  return subject?.kind === 'plan' && typeof subject.text === 'string' && subject.text.trim() ? subject.text : null;
}

/** Where the user's own words about a waiting request go: Orca's choice that says no to this one request
 *  (agent-session-approval-decline.ts), which Fire's engine marks for its other apps too. `wanted`: the choice says
 *  little without words. Null for a request that takes none: a plan always does (its words are the chat's next message
 *  where the agent takes none with a no), any other only where the agent does (`declineFeedback`). */
export type DeclineWords = Readonly<{ optionId: string; wanted: boolean }>;

export function declineWords(items: readonly ItemView[], requestId: string | undefined): DeclineWords | null {
  const body = requestId === undefined ? undefined : items.findLast((entry) => entry.itemId === requestId)?.orca?.body;
  const subject = (body?.subject as { kind?: unknown } | undefined)?.kind;
  if (subject !== undefined && subject !== 'plan' && subject !== 'url') return null; // a kind this page doesn't know (Orca's rule)
  if (!body || (body.declineFeedback !== true && pendingPlan(items, requestId) === null)) return null;
  const options = body.options;
  const no = Array.isArray(options)
    ? (options as { id?: unknown; intent?: unknown; words?: unknown }[]).find((option) => option.intent === 'reject_once') : undefined;
  return typeof no?.id === 'string' ? { optionId: no.id, wanted: no.words === 'wanted' } : null;
}

/** The diff a finished edit call shows, or null for any other call. */
export function editDiffOfCall(call: OrcaToolCall): OrcaEditDiff | null {
  if (call.state === 'running' || call.state === 'failed') return null;
  if (call.name === 'Diff' && call.patch) {
    const input = inputObject(call.input);
    return editDiffFromPatch(str(input?.path) ?? '', call.patch.head, call.patch.truncated);
  }
  if (!EDIT_INPUT_TOOLS.has(call.name)) return null;
  if (call.recordedInput && !inputObject(call.input)) {
    const { input, truncated } = readOrcaToolInput(call.recordedInput);
    return editDiffFromInput(call.name, input, truncated || call.inputTruncated);
  }
  return editDiffFromInput(call.name, call.input, call.inputTruncated);
}

/** The diff once the full patch or input has been read. */
export function completedEditDiff(call: OrcaToolCall, edit: OrcaEditDiff, text: string, partial: boolean): OrcaEditDiff | null {
  if (edit.full === 'patch') return editDiffFromPatch(edit.path, text, partial);
  const { input, truncated } = readOrcaToolInput(text);
  return editDiffFromInput(call.name, input, truncated || partial);
}

/** Whether an item is a finished edit with a diff to show. */
export function isOrcaEditItem(item: ItemView): boolean {
  const call = toolCallFromItem(item);
  return !!call && editDiffOfCall(call) !== null;
}

// ── the turn's changed files (Orca's nativeChatTurnDiffs) ────────────────────

export type OrcaTurnDiffEdit = Readonly<{ call: OrcaToolCall; edit: OrcaEditDiff }>;

export type OrcaTurnDiffFile = {
  path: string;
  /** The path as the card shows it: from the workspace root when a patch names it, else with the home folder as ~. */
  display: string;
  added: number;
  removed: number;
  truncated: boolean;
  edits: OrcaTurnDiffEdit[];
};

export type OrcaTurnDiff = Readonly<{
  files: readonly OrcaTurnDiffFile[];
  added: number;
  removed: number;
  truncated: boolean;
}>;

/** The workspace root a Codex patch reveals: its absolute path less the `b/<relative>` its header names. */
function workspaceRoot(files: readonly OrcaTurnDiffFile[]): string | null {
  for (const file of files) {
    for (const { call } of file.edits) {
      const named = call.patch?.head.match(/^\+\+\+ b\/(.+)$/m)?.[1]?.trim();
      if (named && file.path.endsWith(`/${named}`)) return file.path.slice(0, file.path.length - named.length);
    }
  }
  return null;
}

function homeShortened(path: string): string {
  return path.replace(/^\/(?:Users|home)\/[^/]+(?=\/)/, '~');
}

/** One turn's edits, one row per file in the order first edited, the counts summed; null when it edited nothing. */
export function orcaTurnDiff(items: readonly ItemView[]): OrcaTurnDiff | null {
  const byPath = new Map<string, OrcaTurnDiffFile>();
  for (const item of items) {
    const call = toolCallFromItem(item);
    const edit = call ? editDiffOfCall(call) : null;
    if (!call || !edit) continue;
    const entry = byPath.get(edit.path) ?? { path: edit.path, display: edit.path, added: 0, removed: 0, truncated: false, edits: [] };
    entry.added += edit.diff.adds;
    entry.removed += edit.diff.dels;
    entry.truncated ||= edit.partial;
    entry.edits.push({ call, edit });
    byPath.set(edit.path, entry);
  }
  if (byPath.size === 0) return null;
  const files = [...byPath.values()];
  const root = workspaceRoot(files);
  for (const file of files) file.display = root && file.path.startsWith(root) ? file.path.slice(root.length) : homeShortened(file.path);
  return {
    files,
    added: files.reduce((sum, file) => sum + file.added, 0),
    removed: files.reduce((sum, file) => sum + file.removed, 0),
    truncated: files.some((file) => file.truncated),
  };
}

/** Orca's NATIVE_CHAT_TURN_DIFF_FILE_LIMIT: the card lists this many files before "Show N more". */
export const ORCA_TURN_DIFF_FILE_LIMIT = 20;
