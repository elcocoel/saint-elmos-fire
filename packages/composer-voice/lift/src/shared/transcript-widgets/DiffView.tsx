'use client';

import { useId, useMemo, useState, type ReactNode } from 'react';
import { matchShortcut } from '@elmo/ui/shortcuts';
import { useReadingPreferences, type ReadingPreferences } from '@elmo/ui/reading-preferences';
import { collapseContext, displayRows, type DiffDisplayRow, type DiffEntry } from '../../../../src/diff-display';
import {
  normalizeDiff,
  toPatchText,
  type DiffFile,
  type DiffLine,
  type DiffRange,
  type NormalizedDiff,
} from "./diff";
import { TactilePanel } from '../web-ui';

/**
 * The one diff renderer — Phase B global component, v2. Brain-agnostic: ACP
 * before/after pairs, Hermes rendered diffs, codex multi-file turn-diffs all
 * normalize into the same model and render here.
 *
 * v2: per-file sections (each with its own header, counts and collapse),
 * old/new line-number gutters, intra-line emphasis on paired changes (the eye
 * lands on the words that moved), a stat strip, copy path and copy patch.
 * Brand: adds on ost-sand (new material, warm), deletions on quiet red, mono
 * only inside the body, [var(--accent)] for the single hover accent.
 */

const COLLAPSED_LINES = 24;
const SPLIT_ROW = 'grid grid-cols-2 [&>div]:overflow-auto [&>div+div]:border-s [&>div+div]:border-[var(--border-subtle)]';

const LINE_STYLE: Record<DiffLine['kind'], string> = {
  add: 'bg-[var(--accent-subtle)] text-[var(--text-primary)]',
  del: 'bg-[var(--health-error-surface)] text-[var(--status-error)]',
  context: 'text-[var(--text-secondary)]',
  hunk: 'text-[var(--text-tertiary)] select-none',
  meta: 'text-[var(--text-tertiary)] select-none',
  marker: 'text-[var(--text-tertiary)]',
};

const EMPH_STYLE: Record<'add' | 'del', string> = {
  add: 'bg-[var(--accent)] rounded-sm',
  del: 'bg-[var(--health-error-border)] rounded-sm',
};

function LineText({ line, compact }: { line: DiffLine; compact: boolean }) {
  if (!line.emph || (line.kind !== 'add' && line.kind !== 'del')) {
    return <>{line.text || ' '}</>;
  }
  const [s, e] = line.emph;
  return (
    <>
      {line.text.slice(0, s)}
      <span className={compact && line.kind === 'add' ? 'bg-[var(--accent)] text-[var(--accent-foreground)] rounded-sm' : EMPH_STYLE[line.kind]}>{line.text.slice(s, e)}</span>
      {line.text.slice(e) || ''}
    </>
  );
}

/** GitHub-style five-square stat strip — proportion of adds to dels. */
function StatSquares({ adds, dels }: { adds: number; dels: number }) {
  const total = adds + dels;
  if (total === 0) return null;
  const green = Math.round((adds / total) * 5);
  return (
    <span className="flex items-center gap-[2px]" aria-label={`+${adds} −${dels}`}>
      {Array.from({ length: 5 }, (_, i) => (
        <span
          key={i}
          className={`h-[var(--icon-xs)] w-[var(--icon-xs)] rounded-sm ${
            i < green ? 'bg-[var(--accent)]' : 'bg-[var(--health-error-border)]'
          }`}
        />
      ))}
    </span>
  );
}

function CopyChip({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className="rounded-sm border border-[var(--border)] bg-[var(--surface-card)] px-2 py-0.5 font-display text-label uppercase tracking-widest text-[var(--text-secondary)] transition-colors hover:border-[var(--accent)] hover:text-[var(--text-primary)]"
      onClick={() => {
        void navigator.clipboard.writeText(value).then(() => {
          setCopied(true);
          window.setTimeout(() => setCopied(false), 1200);
        }).catch(() => {});
      }}
    >
      {copied ? 'Copied' : label}
    </button>
  );
}

type HunkSelection = { edits: string[]; selected: string[] };
type HunkTools = (path: string, range: DiffRange, selection: HunkSelection) => ReactNode;

function diffSelections(lines: DiffLine[]) {
  const byHunk = new Map<number, string[]>();
  const byLine = new Map<number, string>();
  let old = 0, next = 0, edits: string[] | undefined;
  for (const [index, line] of lines.entries()) {
    if (line.range) {
      old = line.range.oldStart - Number(line.range.oldLines > 0);
      next = line.range.newStart - Number(line.range.newLines > 0);
      edits = [];
      byHunk.set(index, edits);
    }
    if (line.oldNo !== undefined) old = line.oldNo;
    if (line.newNo !== undefined) next = line.newNo;
    if (edits && (line.kind === 'add' || line.kind === 'del')) {
      const edit = `${line.kind}:${old}:${next}`;
      byLine.set(index, edit);
      edits.push(edit);
    }
  }
  return { byHunk, byLine };
}

function FileSection({ id, file, soleFile, hunkTools, compactPatch, lineSelection, preferences }: {
  id: string;
  preferences: ReadingPreferences;
  file: DiffFile;
  soleFile: boolean;
  hunkTools?: HunkTools;
  compactPatch?: string;
  lineSelection?: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  // Hide per-file meta rows — the section header already says it better.
  const body = file.lines.filter((l) => l.kind !== 'meta');
  const split = preferences.diffView === 'side-by-side';
  const rows = displayRows(body.map((line, index) => ({ line, index })), split, preferences.diffWhitespace);
  const blocks = preferences.diffCollapseUnchanged ? collapseContext(rows) : rows;
  const overflow = blocks.length - COLLAPSED_LINES;
  const visible = expanded || overflow <= 0 ? blocks : blocks.slice(0, COLLAPSED_LINES);
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());
  const { byHunk, byLine } = hunkTools ? diffSelections(body) : { byHunk: undefined, byLine: undefined };
  const showGutter = body.some((l) => l.oldNo !== undefined || l.newNo !== undefined);

  function renderLine({ line, index }: DiffEntry, side?: 'before' | 'after') {
    const edit = line.kind === 'add' || line.kind === 'del' ? byLine?.get(index) : undefined;
    return <div className={`flex min-w-0 ${LINE_STYLE[line.kind]}`}>
      {lineSelection && byLine && <span className="fm-diff-selection-cell">{edit && <input type="checkbox"
        aria-label={line.kind === 'add' ? `Select added line ${line.newNo}` : `Select removed line ${line.oldNo}`}
        checked={selected.has(edit)} onChange={event => {
          const checked = event.currentTarget.checked;
          setSelected(previous => {
            const next = new Set(previous);
            if (checked) next.add(edit); else next.delete(edit);
            return next;
          });
        }} />}</span>}
      {showGutter && <span className="w-14 shrink-0 select-none border-r border-[rgb(var(--border-rgb)/0.7)] pr-1.5 text-right text-label leading-relaxed text-[var(--text-tertiary)]">
        {side === 'after' ? line.newNo ?? '' : line.oldNo ?? ''}
        {!side && <span className="inline-block w-6 text-right">{line.newNo ?? ''}</span>}
      </span>}
      <span className={`w-4 shrink-0 select-none text-center ${line.kind === 'add' ? 'text-[var(--text-secondary)]'
        : line.kind === 'del' ? 'text-[var(--status-error)]' : 'text-transparent'}`}>
        {line.kind === 'add' ? '+' : line.kind === 'del' ? '−' : '·'}
      </span>
      <span className={`min-w-0 flex-1 pr-3 ${preferences.diffWrap ? 'whitespace-pre-wrap break-all' : 'whitespace-pre'}`}>
        <LineText line={line} compact={compactPatch !== undefined} />
      </span>
    </div>;
  }

  function renderRow(row: DiffDisplayRow, key: number) {
    if (!('entry' in row)) return <div key={key} className={SPLIT_ROW} data-diff-pair="">
      {row.before ? renderLine(row.before, 'before') : <div />}
      {row.after ? renderLine(row.after, 'after') : <div />}
    </div>;
    const { entry } = row;
    const { line, index } = entry;
    if (line.kind === 'hunk') {
      const edits = byHunk?.get(index) ?? [];
      return <div key={key} className={`px-3 py-0.5 ${LINE_STYLE.hunk}`} data-diff-change="" tabIndex={-1}>{line.text}
        {line.range && hunkTools?.(file.path, line.range, { edits, selected: edits.filter(edit => selected.has(edit)) })}</div>;
    }
    if (split && line.kind === 'context') return <div key={key} className={SPLIT_ROW}>
      {renderLine(entry, 'before')}{renderLine(entry, 'after')}
    </div>;
    return <div key={key}>{renderLine(entry)}</div>;
  }

  return (
    <div id={id} className={soleFile ? '' : 'border-t border-[var(--border-subtle)] first:border-t-0'}>
      <div className="flex flex-wrap items-center gap-2 bg-[var(--surface-muted)] px-3 py-1.5">
        {compactPatch === undefined
          ? <span className="min-w-0 flex-1 truncate font-mono text-mono-md text-[var(--text-secondary)]" title={file.path}>{file.path}</span>
          : <span className="min-w-0 flex-1" />}
        <StatSquares adds={file.adds} dels={file.dels} />
        {file.adds > 0 && (
          <span className="font-mono text-mono-md text-[var(--text-primary)]">+{file.adds}</span>
        )}
        {file.dels > 0 && (
          <span className="font-mono text-mono-md text-[var(--status-error)]">−{file.dels}</span>
        )}
        <CopyChip value={file.path} label="Copy path" />
        {compactPatch !== undefined && <CopyChip value={compactPatch} label="Copy patch" />}
      </div>
      <div className="max-h-[520px] overflow-auto bg-[var(--background)]">
        <pre className="p-0 font-mono text-mono-md leading-relaxed">
          {visible.map((row, index) => 'hidden' in row
            ? <details key={index}>
              <summary className="cursor-pointer px-3 text-[var(--text-secondary)]">{row.hidden.length} unchanged lines</summary>
              {row.hidden.map(renderRow)}
            </details> : renderRow(row, index))}
        </pre>
      </div>
      {overflow > 0 && (
        <button
          type="button"
          onClick={() => setExpanded((e) => !e)}
          className="block w-full border-t border-[var(--border-subtle)] px-3 py-1.5 text-left font-display text-label uppercase tracking-widest text-[var(--text-secondary)] transition-colors hover:text-[var(--text-primary)]"
        >
          {expanded ? 'Collapse' : `Show ${overflow} more lines`}
        </button>
      )}
    </div>
  );
}

type DiffInput = { path: string; oldText?: string | null; newText: string; diff?: never; hunkTools?: never; lineSelection?: never }
  | { path: string; oldText?: never; newText?: never; diff: NormalizedDiff; hunkTools?: HunkTools; lineSelection?: boolean };

export function DiffView({ path, oldText, newText, diff: providedDiff, hunkTools, lineSelection }: DiffInput) {
  const diff = useMemo(() => providedDiff ?? normalizeDiff({ path, oldText, newText: newText ?? '' }),
    [providedDiff, path, oldText, newText]);
  const patch = useMemo(() => toPatchText(diff), [diff]);
  const multi = diff.files.length > 1;
  const preferences = useReadingPreferences();
  const id = useId();

  return (
    <TactilePanel as="div" className="overflow-hidden rounded-sm border" data-diff-view={preferences.diffView} tabIndex={0}
      onKeyDown={event => {
        const forward = !!matchShortcut('editor.nextChange', event.nativeEvent);
        if (!forward && !matchShortcut('editor.previousChange', event.nativeEvent)) return;
        const marks = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('[data-diff-change]'));
        if (!marks.length) return;
        const current = document.activeElement?.closest<HTMLElement>('[data-diff-change]');
        const index = current ? marks.indexOf(current) : -1;
        const next = index < 0 ? marks[forward ? 0 : marks.length - 1] : marks[(index + (forward ? 1 : -1) + marks.length) % marks.length];
        event.preventDefault();
        event.stopPropagation();
        next.focus({ preventScroll: true });
        next.scrollIntoView({ block: 'nearest' });
      }}>
      {(!providedDiff || multi) && <div className="flex flex-wrap items-center gap-2 border-b border-[var(--border-subtle)] px-3 py-1.5">
        <span className="font-display text-label uppercase tracking-widest text-[var(--text-tertiary)]">
          {multi ? `edit · ${diff.files.length} files` : 'edit'}
        </span>
        {multi && (
          <>
            <span className="min-w-0 flex-1" />
            <StatSquares adds={diff.adds} dels={diff.dels} />
            {diff.adds > 0 && (
              <span className="font-mono text-mono-md text-[var(--text-primary)]">+{diff.adds}</span>
            )}
            {diff.dels > 0 && (
              <span className="font-mono text-mono-md text-[var(--status-error)]">−{diff.dels}</span>
            )}
          </>
        )}
        {!multi && <span className="min-w-0 flex-1" />}
        <CopyChip value={patch} label="Copy patch" />
      </div>}
      {multi && preferences.diffFileTree && <nav className="flex flex-wrap gap-2 border-b border-[var(--border-subtle)] p-2" aria-label="Diff files">
        {diff.files.map((file, index) => <button type="button" className="fm-overlay-control" key={file.path}
          onClick={() => document.getElementById(`${id}-${index}`)?.scrollIntoView({ block: 'nearest' })}>{file.path}</button>)}
      </nav>}
      {diff.files.map((file, index) => (
        <FileSection id={`${id}-${index}`} key={file.path} file={file} soleFile={!multi} hunkTools={hunkTools}
          lineSelection={lineSelection} preferences={preferences}
          compactPatch={providedDiff && !multi ? patch : undefined} />
      ))}
    </TactilePanel>
  );
}
