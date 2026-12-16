// Lifted from: Saint Elmo Systems
// Mode: verbatim
// Modifications: none
'use client';

import { useMemo } from 'react';
import { useFollowTheFoot } from '@/shared/web-ui';
import { SpeakerTurn } from './SpeakerTurn';
import { ActivityStrip, ActivityReadout, SubagentTree, ThinkingPanel, MissionsStrip, type Mission } from '@/shared/transcript-widgets';
import {
  agentDisplayLabel,
  type AgentEndpoint,
  type AgentProfile,
  type AgentView,
  type Turn,
} from '@/lib/domain/types';
import { EMPTY_SESSION_RUNTIME_STATE, type SessionRuntimeState } from '@/lib/domain/session-runtime-state';
import { floorTranscriptProjection } from '@/usecases/transcriptHostProjection';
import { TranscriptHost, useNeutralTranscriptHostEnabled } from './TranscriptHost';

type Props = {
  agent: AgentView;
  turns: Turn[];
  freshSession: boolean;
  /** Pure projection of the runtime's live state for the selected SESSION. */
  runtime: SessionRuntimeState;
  /** Selected agent's live durable missions (gateway-side cron jobs). */
  missions: Mission[];
  allAgents: AgentView[];
  /** WHICH conversation this pane is showing. Read only by the follow policy —
   *  consent to be followed belongs to a transcript, not to the scroll
   *  container it is drawn in, which every surface reuses across navigations. */
  conversationKey?: string | null;
};

export function TranscriptPane({ agent, turns, freshSession, runtime, missions, allAgents, conversationKey = null }: Props) {
  const neutralHost = useNeutralTranscriptHostEnabled();
  const viewportRef = useFollowTheFoot<HTMLElement>({
    signals: [turns, runtime],
    anchorKey: conversationKey,
  });

  const profileMap = useMemo<Map<AgentEndpoint, AgentProfile | null>>(() => {
    const map = new Map(allAgents.map((a) => [a.endpoint, a.profile]));
    // A caller may open an agent before its roster projection catches up. Seed
    // the selected profile so the transcript still renders its display label.
    if (agent && !map.has(agent.endpoint)) map.set(agent.endpoint, agent.profile);
    return map;
  }, [allAgents, agent]);

  const projection = useMemo(() => floorTranscriptProjection(turns, runtime), [turns, runtime]);
  const content = (
    <>
      <MissionsStrip missions={missions} />
      {turns.length === 0 ? (
        <EmptyState agent={agent} freshSession={freshSession} />
      ) : (
        turns.map((turn) => (
          <SpeakerTurn
            key={turn.id}
            turn={turn}
            profiles={profileMap}
            accentIntent={runtime.identity?.accentIntent}
            activity={turn.runtime && <TurnActivity runtime={{ ...EMPTY_SESSION_RUNTIME_STATE, ...turn.runtime }} />}
          />
        ))
      )}
      {!turns.some((turn) => (runtime.turnId !== undefined && turn.turnId === runtime.turnId && turn.runtime)) && <TurnActivity runtime={runtime} />}
    </>
  );

  if (neutralHost) {
    return (
      <TranscriptHost projection={projection} conversationKey={conversationKey}>
        {content}
      </TranscriptHost>
    );
  }

  return (
    <section ref={viewportRef} className="flex-1 overflow-y-auto bg-[var(--background)]">
      <div className="compact-transcript-content mx-auto max-w-reading px-6 py-10 sm:px-8 lg:py-14">
        {content}
      </div>
    </section>
  );
}

function TurnActivity({ runtime }: { runtime: SessionRuntimeState }) {
  return <>
    <ActivityStrip runtime={runtime} />
    <ThinkingPanel thoughtLog={runtime.thoughtLog} />
    <SubagentTree subagents={runtime.subagents} />
    <ActivityReadout runtime={runtime} accentIntent={runtime.identity?.accentIntent} />
    <SessionHint runtime={runtime} />
  </>;
}

const HINT_LINE =
  'mb-6 border-l-2 border-[var(--accent)] pl-4 font-display text-label uppercase tracking-widest text-[var(--text-secondary)]';

/**
 * The live hint line, read from THIS session's own state (ADR-0081 §1/§3).
 * It used to be one application-global string every concurrent agent wrote
 * into, so a second agent's tick erased the first's and any turn ending wiped
 * whatever was showing — which is what made concurrency look like a queue.
 *
 * Notices keep their own lines: a notice the runtime bothered to send is not
 * overwritable by a progress tick (LIVE-SURFACES R10).
 */
function SessionHint({ runtime }: { runtime: SessionRuntimeState }) {
  const notices = runtime.notices;
  const progress = runtime.progress;
  if (notices.length === 0 && !progress) return null;
  return (
    <>
      {/* This lane now carries the answer to a control the operator pressed —
          a Stop's acknowledgement, including the case where nothing was
          running. An answer nobody hears is the silence WO3-B removes, so the
          notices announce; `polite` because a turn may be speaking. Progress
          keeps its own quiet line: it is the runtime narrating itself, not a
          reply to anything a person did. */}
      <div role="status" aria-live="polite" aria-atomic="false">
        {notices.map((notice, index) => (
          <div key={`${notice.code ?? 'notice'}:${index}`} className={HINT_LINE}>
            {[notice.code, notice.text].filter(Boolean).join(' · ')}
          </div>
        ))}
      </div>
      {progress && <div className={HINT_LINE}>{progress}</div>}
    </>
  );
}

function EmptyState({ agent, freshSession }: { agent: AgentView; freshSession: boolean }) {
  const offline = agent.profile === null;
  return (
    <div className="border-l-2 border-[var(--border)] pl-6">
      <div className="mb-1 font-display text-label uppercase tracking-widest text-[var(--text-tertiary)]">
        {offline
          ? 'Unreachable'
          : freshSession
            ? `New session · ${agentDisplayLabel(agent)}`
            : `Floor open · ${agentDisplayLabel(agent)}`}
      </div>
      <p className="font-body text-body-md leading-relaxed text-[var(--text-secondary)]">
        {offline
          ? `No /identity response from ${agent.endpoint}. Is the agent running?`
          : freshSession
            ? 'A fresh session is open. Send the first message when you are ready.'
            : 'The floor is open. Send the first message to begin the intake.'}
      </p>
    </div>
  );
}
