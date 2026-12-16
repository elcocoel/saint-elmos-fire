// Ported from stablyai/orca @ ccd4592:
//   src/renderer/src/components/native-chat/conversation/turns/NativeChatWorkingStatus.tsx
//     (the turn bar under the prompt: "Working for 12s" while it runs, then "Worked for 3m 12s" /
//     "Interrupted after …" / "Failed after …"; settled, it toggles the turn's folded work, with a caret)
//   src/renderer/src/components/native-chat/conversation/turns/use-native-chat-elapsed-seconds.ts (the clock)
//   src/renderer/src/components/native-chat/messages/reasoning/NativeChatReasoningRow.tsx and
//     NativeChatReasoningDisclosure.tsx ("Thought for 4s" with the brain mark, folded; the body below it,
//     indented under the headline, scrolling past 20rem)
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes (Fire): plain elements for Radix Collapsible; Phosphor icons
//   (Brain, CaretRight) for lucide's; English only; the transcript renders the reasoning body with Fire's MarkdownView; styles
//   in native-chat-turns.css with Fire's tokens.
'use client';

import { useEffect, useState, type ReactNode } from 'react';
import { Brain, CaretRight } from '@phosphor-icons/react';

import {
  describeNativeChatTurnStatus,
  formatTurnClock,
  NATIVE_CHAT_TURN_STATUS_COPY,
  nativeChatReasoningHeadline,
  nativeChatReasoningHeadlineText,
  turnStatusLabel,
  type AgentTurnOutcome,
} from '../../shared/native-chat-turn-status';

/** Whole seconds since `startedAt`, ticking once a second while `running`. */
export function useElapsedSeconds(startedAt: number | null, running: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [running]);
  return startedAt === null ? 0 : Math.max(0, Math.floor((now - startedAt) / 1000));
}

/** Fire: the bar's wall-clock time, on its far right; the whole date and time on hover. */
function TurnClock({ at }: { at: number }) {
  const clock = formatTurnClock(at);
  return (
    <time className="fm-turn-bar-clock" dateTime={clock.iso} title={clock.title}>
      {clock.text}
    </time>
  );
}

/** The turn bar under the prompt. Settled with a toggle, it is the button that folds the turn's work. */
export function OrcaTurnBar({
  startedAt,
  workedSeconds,
  verdict,
  clockAt = null,
  expanded = false,
  onToggleExpanded,
}: {
  startedAt: number | null;
  workedSeconds: number | null;
  verdict?: AgentTurnOutcome;
  /** When the reply finished (settled) or the turn started (working); no time when null. */
  clockAt?: number | null;
  expanded?: boolean;
  onToggleExpanded?: () => void;
}) {
  const elapsedSeconds = useElapsedSeconds(startedAt, workedSeconds == null);
  const { key, duration } = describeNativeChatTurnStatus({ workedSeconds, elapsedSeconds, verdict });
  const label = turnStatusLabel(key, duration);
  const clock = clockAt === null ? null : <TurnClock at={clockAt} />;
  if (workedSeconds != null && onToggleExpanded) {
    return (
      <button
        type="button"
        className="fm-turn-bar fm-turn-bar--toggle"
        data-native-chat-turn-status="settled"
        data-verdict={key}
        aria-label={`${label}. ${NATIVE_CHAT_TURN_STATUS_COPY.toggleDetails}`}
        aria-expanded={expanded}
        onClick={onToggleExpanded}
      >
        <span>{label}</span>
        <CaretRight className="fm-turn-bar-caret" aria-hidden="true" />
        {clock}
      </button>
    );
  }
  const active = workedSeconds == null;
  return (
    <div
      className="fm-turn-bar"
      data-native-chat-turn-status={active ? 'active' : 'settled'}
      data-verdict={key}
      aria-label={active ? NATIVE_CHAT_TURN_STATUS_COPY.responding : undefined}
    >
      <span>{label}</span>
      {clock}
    </div>
  );
}

/** "Thought for 4s", folded; open, the reasoning under it. Nothing for an empty block. */
export function OrcaReasoningRow({
  markdown,
  facts,
  turnIsWorking = false,
  defaultOpen = false,
  renderMarkdown = (text) => <div className="fm-reasoning-plain">{text}</div>,
}: {
  markdown: string;
  facts: { state?: string; completedAt?: number; timestamp: number | null };
  turnIsWorking?: boolean;
  defaultOpen?: boolean;
  /** The transcript passes Fire's MarkdownView; plain text otherwise. */
  renderMarkdown?: (markdown: string) => ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  if (!markdown.trim()) return null;
  const headline = nativeChatReasoningHeadlineText(nativeChatReasoningHeadline(facts, { live: turnIsWorking }));
  return (
    <div className="fm-reasoning" data-open={open ? 'true' : undefined}>
      <button type="button" className="fm-reasoning-head" aria-expanded={open} onClick={() => setOpen((was) => !was)}>
        {headline === 'Reasoning' ? null : <span className="fm-sr-only">Reasoning: </span>}
        <Brain className="fm-reasoning-icon" aria-hidden="true" />
        <span className="fm-reasoning-headline">{headline}</span>
        <CaretRight className="fm-reasoning-caret" aria-hidden="true" />
      </button>
      {open ? (
        <div className="fm-reasoning-body">
          {renderMarkdown(markdown)}
        </div>
      ) : null}
    </div>
  );
}
