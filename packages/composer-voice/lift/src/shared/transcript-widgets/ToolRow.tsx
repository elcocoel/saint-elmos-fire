import type { ToolActivity } from "./types";

/**
 * The shared activity grammar — Phase B global component. One row shape for
 * every tool event, whichever brain emitted it: glyph · label · status ·
 * the provider's own summary · wall time. Reads lane data only; renders what
 * arrived, authors nothing.
 *
 * Consumed by ActivityReadout (live readout); built to be reused by any
 * future tool log or tree row.
 */

export function ToolRow({ tool }: { tool: ToolActivity }) {
  const toolKind = tool.kind ?? 'tool';
  // The provider's own naming order: a path when the tool touched one, else
  // the gateway's display context line, else the tool name.
  const label = tool.path ?? tool.context ?? tool.title ?? tool.kind ?? 'working';
  const phaseTag = tool.phase === 'complete' ? 'done' : tool.status;
  return (
    <div className="flex items-center gap-3">
      <span className="select-none font-display text-label uppercase text-[var(--text-primary)]" aria-hidden>
        {toolKind}
      </span>
      <span className="truncate font-mono text-mono-md text-[var(--text-secondary)]">{label}</span>
      {phaseTag && (
        <span className="font-display text-label uppercase tracking-widest text-[var(--text-tertiary)]">
          {phaseTag}
        </span>
      )}
      {tool.summary && (
        <span className="truncate font-body text-body-sm italic text-[var(--text-tertiary)]">
          {tool.summary}
        </span>
      )}
      {tool.durationS !== undefined && (
        <span className="shrink-0 font-mono text-mono-sm text-[var(--text-tertiary)]">
          {tool.durationS.toFixed(1)}s
        </span>
      )}
    </div>
  );
}
