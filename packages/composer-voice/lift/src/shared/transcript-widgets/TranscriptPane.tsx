'use client';

import { useMemo, type ReactNode } from 'react';
import { useFollowTheFoot } from '../web-ui';
import { SpeakerTurn, type TurnHolding, type TurnPlaybackControl, type UnconfirmedTurnControl } from './SpeakerTurn';
import { ActivityStrip } from './ActivityStrip';
import { ActivityReadout } from './ActivityReadout';
import { SubagentTree } from './SubagentTree';
import { ThinkingPanel } from './ThinkingPanel';
import { MissionsStrip, type Mission } from './MissionsStrip';
import type { AgentEndpoint, SessionRuntimeState, Turn } from "./types";

/**
 * THE transcript. One conversation of any size renders here.
 *
 * There used to be two of these — this one and `BoardMeetingTranscript` — and
 * they were the same component twice: `Turn` and `BoardMeetingTurn` were
 * isomorphic, both mapped rows to the same global renderers, and the only real
 * difference was that one held a single `runtime` and the other held one per
 * speaker. That is the singular→keyed generalization, and it is the same one
 * the sovereign dock and the conversation header have already taken. A room is
 * a conversation with a larger roster; it does not get its own transcript.
 *
 * Everything a surface does not have, it passes nothing for: a conversation
 * passes no `readingTurnId` because nothing speaks aloud in it, and a room
 * passes no `missions` because it holds none.
 */
type Props = {
  turns: readonly Turn[];
  /**
   * Who a speaker is. A resolver, not a roster: a 1:1 conversation answers
   * from the agent roster and a room answers from the session authority's own
   * facet join, and neither has to become the other.
   */
  labelFor: (endpoint: AgentEndpoint) => string;
  /**
   * Each live speaker's projection — activity, thinking, plan, usage,
   * delegation. A conversation has one entry; a room has one per speaking
   * seat; a surface whose liveness belongs to something other than a seat (a
   * room's floor, say) passes none and draws none.
   */
  runtimeBySpeaker?: Readonly<Record<AgentEndpoint, SessionRuntimeState>>;
  /** Session-level lines, at the foot: notices, then progress. */
  notices?: readonly { code?: string | null; text: string }[];
  progress?: string | null;
  /** Durable scheduled work, where the surface has any. */
  missions?: readonly Mission[];
  /** The turn being voiced now, so the eye follows the voice. */
  readingTurnId?: string | null;
  /** What this surface says when nothing has been said. Its words, not ours. */
  emptyState?: ReactNode;
  /**
   * Reach further back in THIS conversation, where the authority holding it
   * said material precedes what is shown.
   *
   * A provider-native transcript is read a page at a time — the engine projects
   * every record a runtime holds, and one real session runs to thousands of
   * rows — so the head of this pane is not necessarily the head of the
   * conversation. Offered only when the ENGINE said so: a control that answers
   * with nothing is the same absence-as-verdict shape the session rail already
   * refuses. Absent for every surface whose read speaks for the whole session.
   */
  loadEarlier?: { load: () => void; loading: boolean } | null;
  /** Optional door binding for independently playable durable turn speech. */
  playbackForTurn?: (turnId: string) => TurnPlaybackControl | null;
  /**
   * Optional door binding for a row whose admission this door never witnessed.
   * Keyed by the ROW's own id, because such a row has no canonical turn — that
   * is the whole of what is wrong with it.
   */
  unconfirmedForTurn?: (rowId: string) => UnconfirmedTurnControl | null;
  /**
   * Optional door binding for where each row is held — this device, shared
   * history, neither yet. Keyed by the row's own id. A surface with no device
   * store passes nothing and every row renders exactly as before.
   */
  holdingForTurn?: (rowId: string) => TurnHolding | null;
  /**
   * WHICH conversation this pane is showing.
   *
   * Read only by the follow policy: consent to be followed belongs to a
   * transcript, not to the scroll container it happens to be drawn in. Every
   * surface reuses one container across navigations, so without this, opening a
   * conversation inherits whatever disengagement was left behind in the last
   * one. A surface that never navigates passes nothing.
   */
  conversationKey?: string | null;
};

export function TranscriptPane({
  turns,
  labelFor,
  runtimeBySpeaker = EMPTY_RUNTIMES,
  notices = [],
  progress = null,
  missions = [],
  readingTurnId = null,
  emptyState = null,
  loadEarlier = null,
  playbackForTurn,
  unconfirmedForTurn,
  holdingForTurn,
  conversationKey = null,
}: Props) {
  // The live edge is everything that grows, not just the rows: an activity
  // block or a notice appearing under the last turn moves the foot too.
  const viewportRef = useFollowTheFoot<HTMLElement>({
    signals: [turns, notices, progress, runtimeBySpeaker],
    anchorKey: conversationKey,
  });

  /**
   * Where each live speaker's activity block goes: under that speaker's latest
   * incomplete row INSIDE THE NEWEST OPERATOR ROUND.
   *
   * Incomplete, not merely latest — in a 1:1 the ordinary case is: you send,
   * an operator row is appended, and the agent has produced nothing yet.
   * Anchoring to the latest row would put "thinking" under the agent's
   * PREVIOUS reply, above your new message.
   *
   * But incompleteness alone is not liveness. Three producers mint rows that
   * are PERMANENTLY not-complete: a durable-folded row honestly omits
   * `complete` (terminals are not display_safe, so the window cannot state
   * it), a recovered interrupted row carries `complete: false` forever, and
   * the workspace cache restores both. On the voice lane no assistant row
   * exists until the terminal, so a live turn's activity fell back to the
   * newest stale incomplete row — above the operator's just-sent message —
   * and drew the work above its own cause for the rest of the session.
   *
   * So an operator row RESETS the candidates: it starts a new causal frame,
   * and only work positioned after the newest operator round can be the work
   * that round caused. A speaker with no such row has no anchor, and its
   * block falls to the foot of the pane — below the operator's words, which
   * is exactly where a 1:1 conversation has always drawn it.
   */
  const anchorByEndpoint = useMemo(() => {
    let out: Record<AgentEndpoint, string> = {};
    for (const turn of turns) {
      if (turn.speaker === 'operator') {
        out = {};
        continue;
      }
      if (turn.complete || turn.activity) continue;
      out[turn.speaker.endpoint] = turn.id;
    }
    return out;
  }, [turns]);

  const unanchored = useMemo(
    () => Object.keys(runtimeBySpeaker).filter((endpoint) => !anchorByEndpoint[endpoint]
      && !turns.some((turn) => turn.speaker !== 'operator' && turn.speaker.endpoint === endpoint && turn.runtime && runtimeBySpeaker[endpoint].turnId !== undefined && turn.runtime.turnId === runtimeBySpeaker[endpoint].turnId)),
    [runtimeBySpeaker, anchorByEndpoint, turns],
  );

  // Group existing occurrences by their supplied turn and speaker. Missing
  // identities stay in a session group; they are never attached to a guessed reply.
  const activityGroups = useMemo(() => {
    const groups = new Map<string, { rows: Turn[]; anchor: string }>();
    for (const turn of turns) {
      if (!turn.activity) continue;
      const key = activityKey(turn);
      const group = groups.get(key);
      if (group) group.rows.push(turn);
      else groups.set(key, { rows: [turn], anchor: turn.id });
    }
    const replies = new Map<string, string>();
    for (const turn of turns) {
      if (!turn.activity && turn.speaker !== 'operator' && turn.turnId && !replies.has(activityKey(turn))) {
        replies.set(activityKey(turn), turn.id);
      }
    }
    for (const [key, group] of groups) {
      if (group.rows[0].turnId && replies.has(key)) group.anchor = replies.get(key)!;
    }
    return groups;
  }, [turns]);

  const content = (
    <>
      <MissionsStrip missions={[...missions]} />
      {loadEarlier && turns.length > 0 && (
        // At the HEAD, because that is where the missing material is. The pane
        // follows the foot, so this never steals the eye from the answer.
        <div className="mb-4 flex justify-center">
          <button
            type="button"
            onClick={loadEarlier.load}
            disabled={loadEarlier.loading}
            className="font-display text-label uppercase tracking-widest text-[var(--text-tertiary)] hover:text-[var(--text-secondary)] disabled:opacity-50"
          >
            {loadEarlier.loading ? 'Loading earlier…' : 'Load earlier'}
          </button>
        </div>
      )}
      {turns.length === 0 ? (
        emptyState
      ) : (
        turns.map((turn) => {
          const group = activityGroups.get(activityKey(turn));
          if (turn.activity && group?.anchor !== turn.id) return null;
          const records = group?.anchor === turn.id ? group.rows : [];
          const endpoint = turn.speaker === 'operator' ? null : turn.speaker.endpoint;
          const runtime = turn.runtime ?? (endpoint ? runtimeBySpeaker[endpoint] : undefined);
          const live = endpoint && runtime && (turn.runtime || anchorByEndpoint[endpoint] === turn.id)
            ? runtime : undefined;
          const activity = (
            <>
              {(records.length > 0 || (live && hasActivity(live))) && (
                <ActivityDetails>
                  {records.map((row) => <SpeakerTurn key={row.id} turn={row} labelFor={labelFor} />)}
                  {live && <SpeakerActivity runtime={live} />}
                </ActivityDetails>
              )}
              {live && <SessionHint notices={live.notices} progress={null} />}
            </>
          );
          if (turn.activity) return <div key={turn.id}>{activity}</div>;
          return (
            <SpeakerTurn
              key={turn.id}
              turn={turn}
              labelFor={labelFor}
              accentIntent={runtime?.identity?.accentIntent ?? (endpoint ? runtimeBySpeaker[endpoint]?.identity?.accentIntent : undefined)}
              reading={readingTurnId !== null && turn.id === readingTurnId}
              playback={playbackForTurn?.(turn.speechTurnId ?? turn.id)}
              unconfirmed={unconfirmedForTurn?.(turn.id)}
              holding={holdingForTurn?.(turn.id)}
              activity={activity}
            />
          );
        })
      )}
      {unanchored.map((endpoint) => (
        <div key={endpoint}>
          {hasActivity(runtimeBySpeaker[endpoint]) && (
            <ActivityDetails><SpeakerActivity runtime={runtimeBySpeaker[endpoint]} /></ActivityDetails>
          )}
          <SessionHint notices={runtimeBySpeaker[endpoint].notices} progress={null} />
        </div>
      ))}
      {progress && <ActivityDetails><SessionHint notices={[]} progress={progress} /></ActivityDetails>}
      <SessionHint notices={notices} progress={null} />
    </>
  );

  return (
    <section ref={viewportRef} className="flex-1 overflow-y-auto bg-[var(--background)]">
      <div className="compact-transcript-content mx-auto max-w-reading px-6 py-10 sm:px-8 lg:py-14">
        {content}
      </div>
    </section>
  );
}

function activityKey(turn: Turn): string {
  return JSON.stringify([turn.speaker === 'operator' ? null : turn.speaker.endpoint, turn.turnId ?? null]);
}

function ActivityDetails({ children }: { children: ReactNode }) {
  return (
    <details className="mb-3 text-[var(--text-tertiary)]" data-transcript-activity="">
      <summary className="cursor-pointer font-display text-label">Activity</summary>
      <div className="mt-2">{children}</div>
    </details>
  );
}

function hasActivity(runtime: SessionRuntimeState): boolean {
  return !!(runtime.activity || runtime.thoughtLog || runtime.plan?.length
    || runtime.usage || runtime.subagents.length || runtime.progress);
}

const EMPTY_RUNTIMES: Readonly<Record<AgentEndpoint, SessionRuntimeState>> = Object.freeze({});

/** One speaker's live projection, wherever it is anchored. */
function SpeakerActivity({ runtime }: { runtime: SessionRuntimeState }) {
  return (
    <>
      <ActivityStrip runtime={runtime} />
      <ThinkingPanel thoughtLog={runtime.thoughtLog} />
      <SubagentTree subagents={runtime.subagents} />
      <ActivityReadout runtime={runtime} accentIntent={runtime.identity?.accentIntent} />
      <SessionHint notices={[]} progress={runtime.progress} />
    </>
  );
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
function SessionHint({
  notices,
  progress,
}: {
  notices: readonly { code?: string | null; text: string }[];
  progress: string | null;
}) {
  if (notices.length === 0 && !progress) return null;
  return (
    <>
      {/* This lane carries the ANSWER to a control the operator pressed — a
          Stop's acknowledgement, including the case where nothing was running.
          An answer nobody hears is the same silence a discarded acknowledgement
          was, so the notices announce; `polite` because a turn may be speaking.

          Scoped to the notices, never around the rendered turns: a live region
          over the transcript would announce every streamed token.

          Progress keeps its own quiet line. It is the runtime narrating itself,
          not a reply to anything a person did. */}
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
