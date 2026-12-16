// Lifted from: Saint Elmo Systems
// Mode: verbatim
// Modifications: none
'use client';

import { useEffect, useState, type ReactNode } from 'react';
import { useFollowTheFoot } from '@/shared/web-ui';
import type { TranscriptRenderProjection } from '@/declared/transcriptProjection';

type Props = {
  projection: TranscriptRenderProjection;
  children: ReactNode;
  /** WHICH conversation this host is showing. Read only by the follow policy. */
  conversationKey?: string | null;
};

/** Parallel-standup flag for G5. The incumbent remains the default until the
 * operator drive; open the neutral host with `?neutralTranscript=1`. */
export function useNeutralTranscriptHostEnabled(): boolean {
  const [enabled, setEnabled] = useState(false);
  useEffect(() => {
    setEnabled(new URLSearchParams(window.location.search).get('neutralTranscript') === '1');
  }, []);
  return enabled;
}

/** The ONE web live-boundary transcript host. It preserves the reference door's
 * reading-column layout and follow behavior, but follows T3's whole live
 * edge—not merely transcript rows—so activity-only growth cannot push it offscreen.
 * The follow itself is the shared consensual policy: the live edge reaches an eye
 * that is at the foot, and leaves alone one that is reading further up. */
export function TranscriptHost({ projection, children, conversationKey = null }: Props) {
  const viewportRef = useFollowTheFoot<HTMLElement>({
    signals: [projection.liveEdge],
    anchorKey: conversationKey,
  });

  return (
    <section
      ref={viewportRef}
      className="flex-1 overflow-y-auto bg-[var(--background)]"
      data-transcript-host="neutral"
    >
      <div className="mx-auto max-w-reading px-6 py-10 sm:px-8 lg:py-14">
        {children}
        <TranscriptBoundaryStatus projection={projection} />
      </div>
    </section>
  );
}

function TranscriptBoundaryStatus({ projection }: { projection: TranscriptRenderProjection }) {
  return (
    <>
      {projection.notices.map((notice, index) => (
        <div
          key={`${notice.code ?? 'notice'}:${index}`}
          className="mb-3 border-l-2 border-[var(--border)] pl-4 font-body text-body-sm text-[var(--text-secondary)]"
        >
          {[notice.code, notice.text].filter(Boolean).join(' · ')}
        </div>
      ))}
      {projection.unrecognized.length > 0 && (
        <details className="mb-4 border-l-2 border-[var(--border-subtle)] pl-4 text-[var(--text-tertiary)]">
          <summary className="cursor-pointer font-display text-label uppercase tracking-label">
            {projection.unrecognized.length} unrecognized {projection.unrecognized.length === 1 ? 'event' : 'events'}
          </summary>
          <ul className="mt-2 space-y-2 font-mono text-mono-sm">
            {projection.unrecognized.map((event, index) => (
              // Keyed by position, not by method: the list is append-only and
              // ordered, and several events of one method are several events.
              <li key={`${event.method}#${index}`}>
                {event.method}
                {event.payload !== undefined && (
                  // THE RUNTIME'S OWN EVENT, READABLE. A name told a person
                  // that something happened and nothing about what; the body
                  // already crossed the wire intact and this was the last hop
                  // dropping it.
                  <pre className="mt-1 overflow-x-auto whitespace-pre-wrap break-all text-[var(--text-tertiary)]">
                    {JSON.stringify(event.payload, null, 2)}
                  </pre>
                )}
              </li>
            ))}
          </ul>
        </details>
      )}
      {projection.terminalReason && (
        <div className="mb-4 font-display text-label uppercase tracking-label text-[var(--text-tertiary)]">
          Turn · {projection.terminalReason}
        </div>
      )}
    </>
  );
}

