'use client';

import { useState } from 'react';

/**
 * The one terminal renderer — Phase B global component. Reads lane data only
 * (output / exitCode / truncated); brain-agnostic. Coal ground (the single
 * sanctioned dark surface — it IS a terminal), exit chip, long-output
 * collapse, copy.
 */

const COLLAPSED_LINES = 18;

export function TerminalView({
  output,
  exitCode,
  truncated,
}: {
  output: string;
  exitCode?: number;
  truncated?: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const [copied, setCopied] = useState(false);

  const lines = output.split('\n');
  const overflow = lines.length - COLLAPSED_LINES;
  const visible = expanded || overflow <= 0 ? output : lines.slice(0, COLLAPSED_LINES).join('\n');

  return (
    <div className="overflow-hidden rounded-sm border border-[var(--border)] bg-[var(--brand-ink)]">
      <div className="flex items-center justify-between gap-2 border-b border-[rgb(var(--code-block-text-rgb)/0.1)] px-3 py-1.5">
        <span className="font-display text-label uppercase tracking-widest text-[var(--text-tertiary)]">
          terminal
        </span>
        <span className="flex items-center gap-2">
          {exitCode !== undefined && (
            <span
              className={`rounded-pill border px-2 py-0.5 font-mono text-mono-sm ${
                exitCode === 0
                  ? 'border-[rgb(var(--code-block-text-rgb)/0.2)] text-[var(--text-tertiary)]'
                  : 'border-[rgb(var(--status-error-rgb)/0.60)] text-[var(--status-error)]'
              }`}
            >
              exit {exitCode}
            </span>
          )}
          <button
            type="button"
            className="rounded-sm border border-[rgb(var(--code-block-text-rgb)/0.2)] px-2 py-0.5 font-display text-label uppercase tracking-widest text-[var(--text-tertiary)] transition-colors hover:border-[var(--accent)] hover:text-[var(--code-block-text)]"
            onClick={() => {
              void navigator.clipboard.writeText(output).then(() => {
                setCopied(true);
                window.setTimeout(() => setCopied(false), 1200);
              }).catch(() => {});
            }}
          >
            {copied ? 'Copied' : 'Copy'}
          </button>
        </span>
      </div>
      <pre className="max-h-[420px] overflow-auto p-3 font-mono text-mono-md leading-relaxed text-[var(--code-block-text)]">
        {visible}
        {truncated ? '\n… (truncated at source)' : ''}
      </pre>
      {overflow > 0 && (
        <button
          type="button"
          onClick={() => setExpanded((e) => !e)}
          className="block w-full border-t border-[rgb(var(--code-block-text-rgb)/0.1)] px-3 py-1.5 text-left font-display text-label uppercase tracking-widest text-[var(--text-tertiary)] transition-colors hover:text-[var(--code-block-text)]"
        >
          {expanded ? 'Collapse' : `Show ${overflow} more lines`}
        </button>
      )}
    </div>
  );
}
