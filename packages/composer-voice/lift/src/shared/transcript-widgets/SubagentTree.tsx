import type { SubagentNode } from "./types";

/**
 * Delegation tree — Hermes's subagent.* events, projected and nothing else
 * (agentsOverlay parity). Rows indent by the gateway's own depth field;
 * id-less legacy emitters render flat. Live rows show the latest tool/thinking
 * line verbatim; completed rows show the gateway's own summary + rollups.
 */

function phaseLabel(phase: string, status?: string): string {
  if (phase === 'complete') return status === 'error' ? 'Failed' : 'Done';
  if (phase === 'spawn_requested') return 'Starting';
  if (phase === 'tool') return 'Tool';
  if (phase === 'thinking') return 'Thinking';
  return 'Active';
}

function rollup(n: SubagentNode): string | null {
  const parts: string[] = [];
  if (n.durationS !== undefined) parts.push(`${n.durationS.toFixed(1)}s`);
  const tok = (n.inputTokens ?? 0) + (n.outputTokens ?? 0);
  if (tok > 0) parts.push(`${tok.toLocaleString()} tok`);
  if (n.costUsd !== undefined) parts.push(`$${n.costUsd.toFixed(4)}`);
  const files = (n.filesRead?.length ?? 0) + (n.filesWritten?.length ?? 0);
  if (files > 0) parts.push(`${files} file${files === 1 ? '' : 's'}`);
  return parts.length ? parts.join(' · ') : null;
}

export function SubagentTree({ subagents }: { subagents: SubagentNode[] }) {
  if (subagents.length === 0) return null;
  return (
    <div className="mb-6 rounded-sm border border-[var(--border)] bg-[var(--surface-card)] px-4 py-3">
      <div className="mb-2 font-display text-label uppercase tracking-widest text-[var(--text-tertiary)]">
        delegation
      </div>
      <ul className="space-y-1.5">
        {subagents.map((n) => {
          const done = n.phase === 'complete';
          const failed = done && n.status === 'error';
          const meta = rollup(n);
          return (
            <li
              key={n.id}
              className="flex min-w-0 items-baseline gap-2"
              style={{ paddingLeft: `${(n.depth ?? 0) * 16}px` }}
            >
              <span
                className={[
                  'select-none font-mono text-mono-md',
                  failed
                    ? 'text-[var(--status-error)]'
                    : done
                      ? 'text-[var(--status-success)]'
                      : 'text-[var(--accent-muted)]',
                ].join(' ')}
              >
                {phaseLabel(n.phase, n.status)}
              </span>
              <span className="min-w-0 flex-1 truncate font-body text-body-sm text-[var(--text-primary)]">
                {n.goal ?? n.lastText ?? 'subagent'}
                {n.taskCount !== undefined && n.taskCount > 1 && (
                  <span className="text-[var(--text-tertiary)]"> · {(n.taskIndex ?? 0) + 1}/{n.taskCount}</span>
                )}
              </span>
              {!done && (n.toolName || n.lastText) && n.goal && (
                <span className="hidden max-w-[40%] truncate font-mono text-mono-md text-[var(--text-tertiary)] sm:inline">
                  {n.toolName ?? n.lastText}
                </span>
              )}
              {done && n.summary && (
                <span className="hidden max-w-[40%] truncate font-body text-body-sm italic text-[var(--text-tertiary)] sm:inline">
                  {n.summary}
                </span>
              )}
              {n.model && (
                <span className="shrink-0 font-mono text-mono-sm text-[var(--text-tertiary)]">{n.model}</span>
              )}
              {meta && <span className="shrink-0 font-mono text-mono-sm text-[var(--text-tertiary)]">{meta}</span>}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
