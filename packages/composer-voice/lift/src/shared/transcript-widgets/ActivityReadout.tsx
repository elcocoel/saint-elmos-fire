import type { SessionRuntimeState } from "./types";
import { ToolRow } from './ToolRow';

/**
 * Faithful live activity — rendered ONLY from the brain's real events
 * (thought / tool), read from SessionRuntimeState and nothing else. It has no access
 * to `sending` or the audio floor, so it cannot show a status the brain
 * didn't expose. Blank when the brain emits nothing (honest silence).
 *
 * Tool rows render through the shared ToolRow grammar (Phase B); the thought
 * line stays verbatim — it carries the brain's own face+verb.
 */
type Props = {
  runtime: SessionRuntimeState;
  accentIntent?: 'warm' | 'cool' | 'crimson' | 'neutral';
};

function accentBorder(intent: Props['accentIntent']): string {
  if (intent === 'crimson') return 'border-[var(--status-error)]';
  if (intent === 'cool') return 'border-[var(--text-secondary)]';
  if (intent === 'neutral') return 'border-[var(--border)]';
  return 'border-[var(--accent)]';
}

export function ActivityReadout({ runtime, accentIntent }: Props) {
  const tool = runtime.activity?.tool;
  const thought = runtime.activity?.thought;
  if (!tool && !thought) return null;

  if (tool) {
    return (
      <div className={`mb-6 border-l-2 ${accentBorder(accentIntent)} pl-4`}>
        <ToolRow tool={tool} />
      </div>
    );
  }

  // Thought: render the brain's own line verbatim — we display what arrived;
  // we do not author it.
  return (
    <div className={`mb-6 flex items-center gap-3 border-l-2 ${accentBorder(accentIntent)} pl-4`}>
      <span className="truncate font-body text-body-sm italic text-[var(--text-secondary)]">{thought}</span>
    </div>
  );
}
