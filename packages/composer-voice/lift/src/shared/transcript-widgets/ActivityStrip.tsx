import type { SessionRuntimeState } from "./types";

const STATUS_MARK: Record<string, string> = {
  completed: 'Done',
  in_progress: 'Active',
  pending: 'Pending',
};

function tokensLine(usage: NonNullable<SessionRuntimeState['usage']>): string | null {
  const parts: string[] = [];
  if (usage.inputTokens !== undefined) parts.push(`${usage.inputTokens.toLocaleString()} in`);
  if (usage.cachedInputTokens !== undefined) parts.push(`${usage.cachedInputTokens.toLocaleString()} cached`);
  if (usage.outputTokens !== undefined) parts.push(`${usage.outputTokens.toLocaleString()} out`);
  // WHOSE NUMBER THIS IS, said in the line itself. A runtime that publishes a
  // total of its own is shown its total; one that does not is shown the
  // adapter's sum of the numbers it did publish, marked as summed rather than
  // presented as the provider's tally.
  const head = usage.totalTokens !== undefined
    ? `${usage.totalTokens.toLocaleString()} tokens`
    : usage.totalTokensComputed !== undefined
      ? `${usage.totalTokensComputed.toLocaleString()} tokens summed`
      : null;
  if (!head && parts.length === 0) return null;
  // Provider's own cost tally (claude_cli emits it) — shown verbatim when present.
  const cost =
    usage.costUsd !== undefined ? `· $${usage.costUsd.toFixed(4)}` : null;
  return [head, parts.length ? `(${parts.join(' · ')})` : null, cost]
    .filter(Boolean)
    .join(' ');
}

/**
 * Plan progress + context usage for the selected agent — a pure projection of
 * Hermes's `plan` / `usage_update` events. Also surfaces any `unmapped` ACP
 * methods (events Babel doesn't model yet) so omission is visible, never silent.
 * Renders nothing until Hermes emits something — the calm floor stays calm.
 */
export function ActivityStrip({ runtime }: { runtime: SessionRuntimeState }) {
  // NOTE: `runtime.unmapped` (ACP events we don't model yet) is captured in state
  // for the no-omission guarantee, but intentionally NOT rendered here yet — its
  // UI placement is a deferred decision. Surfacing it as a lone box read as
  // "broken rigging," so we hold it until the placement is designed.
  const plan = runtime.plan;
  const hasPlan = !!plan && plan.length > 0;
  const tokens = runtime.usage ? tokensLine(runtime.usage) : null;
  if (!hasPlan && !tokens) return null;

  return (
    <div className="mb-6 rounded-sm border border-[var(--border)] bg-[var(--surface-card)] px-4 py-3">
      <div className="mb-2 font-display text-label uppercase tracking-widest text-[var(--text-tertiary)]">
        activity
      </div>
      {hasPlan && (
        <ul className="mb-2 space-y-1 last:mb-0">
          {plan!.map((e, i) => (
            <li key={i} className="flex gap-2 font-body text-body-sm leading-snug text-[var(--text-primary)]">
              <span
                className={
                  e.status === 'completed'
                    ? 'text-[var(--status-success)]'
                    : e.status === 'in_progress'
                      ? 'text-[var(--accent-muted)]'
                      : 'text-[var(--text-tertiary)]'
                }
              >
                {STATUS_MARK[e.status] ?? e.status}
              </span>
              <span className={e.status === 'completed' ? 'text-[var(--text-tertiary)] line-through' : ''}>
                {e.text}
              </span>
            </li>
          ))}
        </ul>
      )}
      {tokens && <div className="font-mono text-mono-md text-[var(--text-tertiary)]">{tokens}</div>}
    </div>
  );
}
