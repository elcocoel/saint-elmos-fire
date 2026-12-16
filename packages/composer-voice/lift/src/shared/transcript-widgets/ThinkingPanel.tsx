'use client';

import { useState } from 'react';

/**
 * The turn's reasoning stream — Phase B global component. Verbatim and
 * brain-agnostic: Hermes faces/traces, Claude extended thinking, Codex
 * reasoning all accumulate into SessionRuntimeState.thoughtLog and render here.
 * Collapsed by default (the calm floor stays calm); one click opens the
 * full faithful log. Authors nothing.
 */
export function ThinkingPanel({ thoughtLog }: { thoughtLog: string }) {
  const [open, setOpen] = useState(false);
  if (!thoughtLog) return null;

  const lines = thoughtLog.split('\n').length;
  const words = thoughtLog.split(/\s+/).filter(Boolean).length;

  return (
    <div className="mb-6 overflow-hidden rounded-sm border border-[var(--border)] bg-[var(--surface-card)]">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="flex w-full items-baseline gap-3 px-4 py-2 text-left transition-colors hover:bg-[var(--surface-muted)]"
        aria-expanded={open}
      >
        <span className="font-display text-label uppercase tracking-widest text-[var(--text-tertiary)]">
          thinking
        </span>
        <span className="font-mono text-mono-sm text-[var(--text-tertiary)]">
          {words.toLocaleString()} words{lines > 1 ? ` · ${lines} lines` : ''}
        </span>
        <span className="ml-auto font-display text-label uppercase tracking-widest text-[var(--text-tertiary)]">
          {open ? 'collapse' : 'expand'}
        </span>
      </button>
      {open && (
        <div className="max-h-[360px] overflow-auto border-t border-[var(--border-subtle)] bg-[var(--surface-muted)] px-4 py-3">
          <pre className="whitespace-pre-wrap break-words font-body text-body-sm italic leading-relaxed text-[var(--text-secondary)]">
            {thoughtLog}
          </pre>
        </div>
      )}
    </div>
  );
}
