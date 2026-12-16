/**
 * One diff model for every brain — the Phase B normalizer, v2.
 *
 * Three faithful inputs land on the diff lane:
 *  - ACP / Claude Edit-Write:  { path, oldText?, newText }  (raw before/after)
 *  - Hermes gateway:           newText is an already-rendered unified diff
 *  - Codex app-server:         newText is the turn's aggregated unified diff
 *                              (often MULTI-FILE: real `diff --git` sections)
 *
 * v2 adds: per-file sections, old/new line numbers, and intra-line emphasis
 * (paired del/add lines carry the changed span, so the eye lands on the words
 * that moved — not the whole line). Pure TS — no React, no DOM (Rosetta).
 */

export type DiffLineKind = 'add' | 'del' | 'context' | 'hunk' | 'meta' | 'marker';

export type DiffRange = { oldStart: number; oldLines: number; newStart: number; newLines: number };

export type DiffLine = {
  kind: DiffLineKind;
  text: string;
  /** 1-based line number in the OLD file (del + context). */
  oldNo?: number;
  /** 1-based line number in the NEW file (add + context). */
  newNo?: number;
  /** Intra-line changed span [start, end) — set on paired del/add lines. */
  emph?: [number, number];
  range?: DiffRange;
};

export type DiffFile = {
  path: string;
  lines: DiffLine[];
  adds: number;
  dels: number;
};

export type NormalizedDiff = {
  files: DiffFile[];
  adds: number;
  dels: number;
};

// ── detection ────────────────────────────────────────────────────────────────

function looksLikeUnifiedDiff(text: string): boolean {
  const head = text.slice(0, 2000);
  if (/^diff --git /m.test(head)) return true;
  if (/^@@ /m.test(head)) return true;
  if (/^--- /m.test(head) && /^\+\+\+ /m.test(head)) return true;
  if (/^a\/.*(→|->).*b\//m.test(head)) return true;
  return false;
}

// ── intra-line emphasis ──────────────────────────────────────────────────────
// Pair consecutive del-runs with the add-run that follows (index-wise), and
// mark the changed middle (common prefix/suffix stripped). Only when the pair
// actually shares an edge — a fully different line gets no emphasis (honest).

function markEmphasis(lines: DiffLine[]): void {
  let i = 0;
  while (i < lines.length) {
    if (lines[i].kind !== 'del') {
      i++;
      continue;
    }
    const delStart = i;
    while (i < lines.length && lines[i].kind === 'del') i++;
    const addStart = i;
    while (i < lines.length && lines[i].kind === 'add') i++;
    const dels = lines.slice(delStart, addStart);
    const adds = lines.slice(addStart, i);
    const pairs = Math.min(dels.length, adds.length);
    for (let p = 0; p < pairs; p++) {
      const a = dels[p].text;
      const b = adds[p].text;
      if (a === b) continue;
      let prefix = 0;
      const max = Math.min(a.length, b.length);
      while (prefix < max && a[prefix] === b[prefix]) prefix++;
      let suffix = 0;
      while (
        suffix < max - prefix &&
        a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
      ) suffix++;
      // Emphasize only when the lines genuinely share an edge — otherwise the
      // whole line changed and full-line tinting already says so.
      if (prefix + suffix === 0) continue;
      if (prefix + suffix < a.length) {
        dels[p].emph = [prefix, a.length - suffix];
      }
      if (prefix + suffix < b.length) {
        adds[p].emph = [prefix, b.length - suffix];
      }
    }
  }
}

// ── unified parsing (multi-file aware) ───────────────────────────────────────

const GIT_HEADER = /^diff --git a\/(.+?) b\/(.+)$/;
const HERMES_HEADER = /^a\/(.+?)\s*(?:→|->)\s*b\/(.+)$/;
const HUNK_HEADER = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

function parseUnified(text: string, fallbackPath: string): DiffFile[] {
  const files: DiffFile[] = [];
  let current: DiffFile | null = null;
  let oldNo = 0;
  let newNo = 0;

  const open = (path: string) => {
    // A fallback stub that collected only meta preamble (e.g. the gateway's
    // "review diff" banner before its a/→b/ header) is replaced, not kept —
    // its meta rides along into the real file.
    if (current !== null && current.lines.every((l) => l.kind === 'meta')) {
      files.pop();
      const carried = current.lines;
      current = { path, lines: carried, adds: 0, dels: 0 };
    } else {
      current = { path, lines: [], adds: 0, dels: 0 };
    }
    files.push(current);
    oldNo = 0;
    newNo = 0;
  };

  for (const raw of text.split('\n')) {
    const git = GIT_HEADER.exec(raw);
    const hermes = HERMES_HEADER.exec(raw);
    if (git || hermes) {
      open((git ?? hermes)![2] ?? (git ?? hermes)![1]);
      current!.lines.push({ kind: 'meta', text: raw });
      continue;
    }
    if (current === null) open(fallbackPath);
    const file = current!;

    const hunk = HUNK_HEADER.exec(raw);
    if (hunk) {
      oldNo = parseInt(hunk[1], 10);
      newNo = parseInt(hunk[2], 10);
      file.lines.push({ kind: 'hunk', text: raw });
    } else if (
      raw.startsWith('index ') ||
      raw.startsWith('--- ') ||
      raw.startsWith('+++ ') ||
      raw.startsWith('new file') ||
      raw.startsWith('deleted file') ||
      raw.includes('review diff')
    ) {
      file.lines.push({ kind: 'meta', text: raw });
    } else if (raw.startsWith('+')) {
      file.adds += 1;
      file.lines.push({ kind: 'add', text: raw.slice(1), newNo: newNo || undefined });
      if (newNo) newNo++;
    } else if (raw.startsWith('-')) {
      file.dels += 1;
      file.lines.push({ kind: 'del', text: raw.slice(1), oldNo: oldNo || undefined });
      if (oldNo) oldNo++;
    } else {
      file.lines.push({
        kind: 'context',
        text: raw.startsWith(' ') ? raw.slice(1) : raw,
        oldNo: oldNo || undefined,
        newNo: newNo || undefined,
      });
      if (oldNo) oldNo++;
      if (newNo) newNo++;
    }
  }

  for (const f of files) {
    // Trim trailing blank context.
    while (f.lines.length > 0) {
      const last = f.lines[f.lines.length - 1];
      if (last.kind === 'context' && last.text === '') f.lines.pop();
      else break;
    }
    markEmphasis(f.lines);
  }
  return files.filter((f) => f.lines.length > 0);
}

// ── LCS diff for raw before/after pairs ──────────────────────────────────────

const LCS_CAP = 400;

function lcsDiff(oldLines: string[], newLines: string[]): DiffLine[] {
  const n = oldLines.length;
  const m = newLines.length;
  if (n > LCS_CAP || m > LCS_CAP) {
    return [
      ...oldLines.map((t, i) => ({ kind: 'del' as const, text: t, oldNo: i + 1 })),
      ...newLines.map((t, i) => ({ kind: 'add' as const, text: t, newNo: i + 1 })),
    ];
  }
  const dp: number[][] = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] =
        oldLines[i] === newLines[j]
          ? dp[i + 1][j + 1] + 1
          : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (oldLines[i] === newLines[j]) {
      out.push({ kind: 'context', text: oldLines[i], oldNo: i + 1, newNo: j + 1 });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      out.push({ kind: 'del', text: oldLines[i], oldNo: i + 1 });
      i++;
    } else {
      out.push({ kind: 'add', text: newLines[j], newNo: j + 1 });
      j++;
    }
  }
  while (i < n) {
    out.push({ kind: 'del', text: oldLines[i], oldNo: i + 1 });
    i++;
  }
  while (j < m) {
    out.push({ kind: 'add', text: newLines[j], newNo: j + 1 });
    j++;
  }
  return out;
}

/** Collapse long context runs (keep 3 lines around changes). */
function foldContext(lines: DiffLine[]): DiffLine[] {
  const KEEP = 3;
  const out: DiffLine[] = [];
  let run: DiffLine[] = [];
  const flush = (isEdge: boolean) => {
    if (run.length <= KEEP * 2 + 1 || isEdge) {
      out.push(...run);
    } else {
      out.push(...run.slice(0, KEEP));
      out.push({ kind: 'hunk', text: `··· ${run.length - KEEP * 2} unchanged lines ···` });
      out.push(...run.slice(-KEEP));
    }
    run = [];
  };
  for (const line of lines) {
    if (line.kind === 'context') run.push(line);
    else {
      flush(out.length === 0);
      out.push(line);
    }
  }
  if (run.length > KEEP + 1) {
    out.push(...run.slice(0, KEEP));
    out.push({ kind: 'hunk', text: `··· ${run.length - KEEP} unchanged lines ···` });
  } else {
    out.push(...run);
  }
  return out;
}

// ── entry point ──────────────────────────────────────────────────────────────

export function normalizeDiff(input: {
  path: string;
  oldText?: string | null;
  newText: string;
}): NormalizedDiff {
  const newText = input.newText ?? '';
  let files: DiffFile[];

  if (looksLikeUnifiedDiff(newText)) {
    files = parseUnified(newText, input.path);
  } else if (typeof input.oldText === 'string') {
    const lines = foldContext(lcsDiff(input.oldText.split('\n'), newText.split('\n')));
    markEmphasis(lines);
    files = [{
      path: input.path,
      lines,
      adds: lines.filter((l) => l.kind === 'add').length,
      dels: lines.filter((l) => l.kind === 'del').length,
    }];
  } else {
    const lines = newText.split('\n').map((t, i) => ({
      kind: 'add' as const, text: t, newNo: i + 1,
    }));
    files = [{ path: input.path, lines, adds: lines.length, dels: 0 }];
  }

  return {
    files,
    adds: files.reduce((s, f) => s + f.adds, 0),
    dels: files.reduce((s, f) => s + f.dels, 0),
  };
}

/** An explicit before/after pair, including trailing newline changes and three lines of context. */
export function normalizeTextDiff(path: string, before: string, after: string): NormalizedDiff | undefined {
  if (before === after) return;
  const old = before.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  const next = after.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  const context = 3;
  let prefix = 0;
  let suffix = 0;
  const shortest = Math.min(old.length, next.length);
  while (prefix < shortest && old[prefix] === next[prefix]) prefix++;
  while (suffix < shortest - prefix && old[old.length - suffix - 1] === next[next.length - suffix - 1]) suffix++;
  const oldMiddle = old.slice(prefix, old.length - suffix);
  const newMiddle = next.slice(prefix, next.length - suffix);
  // Avoid treating an entire large file as replaced when the shared LCS limit is reached.
  if (oldMiddle.length && newMiddle.length && Math.max(oldMiddle.length, newMiddle.length) > LCS_CAP) return;
  const first = Math.max(0, prefix - context);
  const unchanged = (value: string, oldNo: number, newNo: number): DiffLine =>
    ({ kind: 'context', text: value, oldNo, newNo });
  const lines = [
    ...old.slice(first, prefix).map((value, index) => unchanged(value, first + index + 1, first + index + 1)),
    ...lcsDiff(oldMiddle, newMiddle).map(line => ({ ...line,
      oldNo: line.oldNo === undefined ? undefined : line.oldNo + prefix,
      newNo: line.newNo === undefined ? undefined : line.newNo + prefix,
    })),
    ...old.slice(old.length - suffix, old.length - suffix + Math.min(suffix, context)).map((value, index) =>
      unchanged(value, old.length - suffix + index + 1, next.length - suffix + index + 1)),
  ];

  const hunks: { start: number; end: number }[] = [];
  lines.forEach((line, i) => {
    if (line.kind === 'context') return;
    const start = Math.max(0, i - context);
    const end = Math.min(lines.length, i + context + 1);
    const last = hunks.at(-1);
    if (last && last.end >= start) last.end = end;
    else hunks.push({ start, end });
  });

  let emitted = 0;
  let oldLine = first, newLine = first;
  const output: DiffLine[] = [];
  for (const { start, end } of hunks) {
    while (emitted < start) {
      if (lines[emitted].oldNo !== undefined) oldLine++;
      if (lines[emitted].newNo !== undefined) newLine++;
      emitted++;
    }
    const block = lines.slice(start, end);
    const oldLines = block.filter(line => line.oldNo !== undefined).length;
    const newLines = block.filter(line => line.newNo !== undefined).length;
    const range = { oldStart: oldLine + Number(oldLines > 0), oldLines, newStart: newLine + Number(newLines > 0), newLines };
    output.push({ kind: 'hunk', text: `@@ -${range.oldStart},${oldLines} +${range.newStart},${newLines} @@`, range });
    for (const line of block) {
      const terminated = line.text.endsWith('\n');
      output.push({ ...line, text: terminated ? line.text.slice(0, -1) : line.text });
      if (!terminated) output.push({ kind: 'marker', text: '\\ No newline at end of file' });
    }
    oldLine += oldLines;
    newLine += newLines;
    emitted = end;
  }
  markEmphasis(output);
  const adds = output.filter(l => l.kind === 'add').length;
  const dels = output.filter(l => l.kind === 'del').length;
  return { files: [{ path, lines: output, adds, dels }], adds, dels };
}

/** Serialize back to a clean unified patch (the Copy diff affordance). */
export function toPatchText(diff: NormalizedDiff): string {
  const out: string[] = [];
  for (const f of diff.files) {
    out.push(`--- a/${f.path}`);
    out.push(`+++ b/${f.path}`);
    for (const l of f.lines) {
      if (l.kind === 'meta') continue;
      if (l.kind === 'marker') out.push(l.text);
      else if (l.kind === 'hunk') out.push(l.text.startsWith('@@') ? l.text : `@@ ${l.text} @@`);
      else if (l.kind === 'add') out.push(`+${l.text}`);
      else if (l.kind === 'del') out.push(`-${l.text}`);
      else out.push(` ${l.text}`);
    }
  }
  return out.join('\n');
}
