// Ported from stablyai/orca @ ccd4592:
//   src/renderer/src/components/native-chat/usage/NativeChatContextUsageRing.tsx
//     (the context card: "Context" with used/window, a bar, the provider's breakdown largest first with each
//     row's share of the window, the estimate note; hover opens it after 150ms and closes it 100ms after the
//     pointer leaves, a click or Enter opens it and never toggles it shut, it never takes focus from the composer)
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes:
//   - The ring is Fire's own context wheel (ContextWindowIndicator), in Fire's spot just left of the model name;
//     Orca's card opens from it. Radix Popover and Progress are replaced by NativeChatPopover and a plain bar,
//     with Orca's sizes (w-72, p-4, a 6px bar, 12px rows) and Fire's tokens. English strings.
//   - The numbers come from the companion server (GET /api/chats/{id}/options → context: Orca's
//     agentSession.options contextUsage.current, with its categories).
// From Orca v1.4.309 (same license): the readout is Orca's, through @elmo/orca-chat (context-usage.ts: Orca's selector
//   and summary, lifted): the card's head "used/window (x%)" (the percent to 0.1), "x%" with the ring filled to it when
//   the provider states only a percentage, the rows loaded on demand apart under Orca's note and counted in tokens, the
//   label with the percent. The summary comes in from the caller (the host's answer and the latest turn's facts).
'use client';

import { ChartPieSlice } from '@phosphor-icons/react';
import { SurfaceHead } from '@elmo/ui/SurfaceHead';
import { useCallback, useEffect, useRef, type CSSProperties } from 'react';

import { ContextWindowIndicator } from '@/shared/control-dock-widgets';
import {
  CONTEXT_USAGE_COPY,
  contextUsageRingReadout,
  contextUsageRowGroups,
  contextUsageWords,
  formatContextTokenCount,
  type ContextUsageRowEntry,
  type NativeChatContextUsageSummary,
} from '@elmo/orca-chat/generated/chat.js';
import { Popover, usePopover } from '@elmo/ui/orca/components/native-chat/NativeChatPopover';

/** Long enough that a pointer crossing the ring toward the model name doesn't flash the card. */
const HOVER_OPEN_DELAY_MS = 150;
/** Long enough for the pointer to cross the gap between the ring and the card. */
const HOVER_CLOSE_DELAY_MS = 100;

export function contextUsageLabel(usage: NativeChatContextUsageSummary): string {
  return contextUsageWords(usage).label;
}

/** Deferred rows sit outside the window, so they show tokens rather than a share of it. */
function ContextUsageRows({ rows }: { rows: readonly ContextUsageRowEntry[] }) {
  return (
    <ul className="fm-context-card-rows">
      {rows.map(({ key, row }) => (
        <li key={key} data-deferred={row.deferred ? 'true' : undefined}>
          <span className="fm-context-card-name">{row.name}</span>
          <span className="fm-context-card-share">{row.deferred ? formatContextTokenCount(row.tokens) : `${row.percentage}%`}</span>
        </li>
      ))}
    </ul>
  );
}

/** Orca's card body: title and counts, the bar, the counted rows, the rows loaded on demand, the estimate note.
 *  Exported for tests. */
export function ContextUsageCard({ usage, onClose }: { usage: NativeChatContextUsageSummary; onClose?: () => void }) {
  const { filled, critical } = contextUsageRingReadout(usage);
  const words = contextUsageWords(usage);
  const { counted, deferred } = contextUsageRowGroups(usage);
  return (
    <div className="fm-context-card">
      <SurfaceHead icon={<ChartPieSlice aria-hidden="true" />} title={CONTEXT_USAGE_COPY.title} onClose={onClose}>
        <span className="fm-context-card-count">{words.head}</span>
      </SurfaceHead>
      <div
        className="fm-context-card-bar"
        role="progressbar"
        aria-label={words.label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={filled}
        data-critical={critical ? 'true' : undefined}
      >
        <span style={{ width: `${filled}%` }} />
      </div>
      {counted.length > 0 ? <ContextUsageRows rows={counted} /> : null}
      {deferred.length > 0 ? (
        <div className="fm-context-card-deferred">
          <p className="fm-context-card-note">{CONTEXT_USAGE_COPY.deferredNote}</p>
          <ContextUsageRows rows={deferred} />
        </div>
      ) : null}
      {usage.estimated ? <p className="fm-context-card-note">{CONTEXT_USAGE_COPY.estimated}</p> : null}
    </div>
  );
}

/** Fire's wheel filled to a stated percentage, for a provider that names no token counts (Orca: the same ring). */
function PercentWheel({ filled, label }: { filled: number; label: string }) {
  return (
    <span
      className="se-context-window"
      role="img"
      aria-label={label}
      title={label}
      style={{ '--context-window-progress-offset': String(1 - filled / 100) } as CSSProperties}
    >
      <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
        <circle className="se-context-window-track" cx="12" cy="12" r="9" pathLength="1" />
        <circle className="se-context-window-progress" cx="12" cy="12" r="9" pathLength="1" />
      </svg>
    </span>
  );
}

/** Fire's context wheel, opening Orca's context card. Nothing when the chat reports no context. */
export function ChatContextUsage({ usage }: { usage: NativeChatContextUsageSummary | null | undefined }) {
  const trigger = useRef<HTMLButtonElement>(null);
  const popover = usePopover(trigger, 'center', 288, { offset: 8, refocus: false });
  const pending = useRef<ReturnType<typeof setTimeout> | null>(null);
  const drop = useCallback(() => {
    if (pending.current) clearTimeout(pending.current);
    pending.current = null;
  }, []);
  useEffect(() => drop, [drop]);
  const { setOpen } = popover;
  const setOpenNow = useCallback(
    (next: boolean) => {
      drop();
      setOpen(next);
    },
    [drop, setOpen],
  );
  const setOpenAfterHover = useCallback(
    (next: boolean) => {
      drop();
      pending.current = setTimeout(() => setOpen(next), next ? HOVER_OPEN_DELAY_MS : HOVER_CLOSE_DELAY_MS);
    },
    [drop, setOpen],
  );
  if (!usage) return null;
  const { critical, filled, tokens } = contextUsageRingReadout(usage);
  const label = contextUsageLabel(usage);
  const onEnter = (event: React.PointerEvent) => {
    if (event.pointerType === 'mouse') setOpenAfterHover(true);
  };
  const onLeave = (event: React.PointerEvent) => {
    if (event.pointerType === 'mouse') setOpenAfterHover(false);
  };
  return (
    <>
      <button
        ref={trigger}
        type="button"
        className="fm-context-wheel"
        aria-label={label}
        aria-expanded={popover.open}
        data-critical={critical ? 'true' : undefined}
        data-estimated={usage.estimated ? 'true' : undefined}
        onPointerEnter={onEnter}
        onPointerLeave={onLeave}
        onContextMenu={() => setOpenNow(false)}
        // A read-only readout: pressing it must not pull focus out of the composer.
        onMouseDown={(event) => event.preventDefault()}
        onClick={(event) => {
          // Open, never toggle: a hover already opened it, and a click must not close it.
          event.preventDefault();
          setOpenNow(true);
        }}
      >
        {tokens ? (
          <ContextWindowIndicator usedTokens={usage.usedTokens} limitTokens={usage.windowTokens} />
        ) : (
          <PercentWheel filled={filled} label={label} />
        )}
      </button>
      {popover.open ? (
        <Popover
          place={popover.place}
          panel={popover.panel}
          label={label}
          className="fm-popover--context"
          onPointerEnter={onEnter}
          onPointerLeave={onLeave}
        >
          <ContextUsageCard usage={usage} onClose={() => setOpenNow(false)} />
        </Popover>
      ) : null}
    </>
  );
}
