// Lifted from: Saint Elmo Systems
// Mode: verbatim
// Modifications: none
'use client';

import { useCallback, useMemo } from 'react';
import {
  agentDisplayLabel,
  type AgentEndpoint,
  type AgentView,
  type Turn,
} from '@/lib/domain/types';
import type { SessionRuntimeState } from '@/lib/domain/session-runtime-state';
import type { Mission, TurnHolding, TurnPlaybackControl, UnconfirmedTurnControl } from '@/shared/transcript-widgets';
import { TranscriptEmptyState, TranscriptPane as SovereignTranscriptPane } from '@/shared/transcript-widgets';
import { TranscriptPane as ReferenceTranscriptPane } from './TranscriptPane';
import { resolveProductionTranscriptRenderer, useTranscriptLab } from '@/lib/transcript-lab';
import type { MessagePlaybackProjection } from '@/lib/voice/message-playback';

/**
 * The one Fire binding from a 1:1 conversation into THE transcript.
 *
 * Two things live here so they cannot drift apart again:
 *
 * **The agent→roster translation.** The sovereign pane takes a `labelFor` and a
 * per-speaker runtime map, because a room needs both and a conversation is the
 * N=1 case of each. This turns one `AgentView` and one `SessionRuntimeState`
 * into exactly that — the reduction, stated once rather than at every mount.
 *
 * **The parity-lab swap.** The reference renderer keeps its own props and its
 * own body on purpose: it carries the declared-rail / neutral-host program
 * (`?neutralTranscript=1`) and is a genuine independent implementation, which
 * is what makes the comparison worth anything. Translating here means the
 * sovereign pane could take its roster shape without the reference having to
 * be rewritten alongside it.
 *
 * Every 1:1 conversation surface mounts THIS, never a renderer directly.
 * `CreateAgentView` was mounting the reference renderer straight, in
 * production, unconditionally — the same defect the dock's second body was, in
 * a different costume.
 */
type ConversationTranscriptProps = {
  agent: AgentView;
  turns: Turn[];
  freshSession: boolean;
  runtime: SessionRuntimeState;
  missions: Mission[];
  allAgents: AgentView[];
  /**
   * WHICH conversation this is — endpoint AND session. Read only by the follow
   * policy: both renderers reuse one scroll container across navigations, and
   * consent to be followed belongs to a transcript rather than to a container.
   */
  conversationKey?: string | null;
  /**
   * A row whose admission this door never witnessed offers the person the two
   * resolutions only they can pick between. Keyed by the ROW's id: such a row
   * has no canonical turn, which is precisely what is wrong with it.
   */
  onResendUnwitnessed?: (rowId: string) => void;
  onDismissUnwitnessed?: (rowId: string) => void;
  speechPlaybackByTurn?: Readonly<Record<string, MessagePlaybackProjection>>;
  onPlaySpeech?: (turnId: string) => void;
  onPauseSpeech?: () => void;
  onResumeSpeech?: () => void;
  onSkipSpeech?: (turnId: string) => void;
  /**
   * An explicit renderer choice suppresses the parity-lab read entirely — the
   * same seam every other fixture fact on this floor uses. A deterministic Dev
   * Lab place must not resolve its renderer from the operator's live URL, and
   * "must not read it" has to mean the read never runs: a hook cannot be
   * skipped by a condition, so the lab read lives in its own component and a
   * fixture never mounts that component at all.
   */
  renderer?: 'reference' | 'sovereign';
  /**
   * Reach further back in this conversation. Passed straight through to the
   * pane — this component owns the agent→roster reduction, not the paging,
   * whose one owner is the view model's `loadEarlierTranscript`.
   */
  loadEarlier?: { load: () => void; loading: boolean } | null;
  /**
   * Where each row is held — this device, shared history, neither yet — by
   * row id, as the view model derived it (slice 4 honest states). Absent on a
   * surface with no device store.
   */
  holdingByRow?: ReadonlyMap<string, TurnHolding>;
  /** This device's lines about this conversation: at risk, not saved here. Shown with the notices. */
  deviceNotices?: readonly { code?: string | null; text: string }[];
};

const EMPTY_NOTICES: readonly { code?: string | null; text: string }[] = [];

export function ConversationTranscript({ renderer, ...rest }: ConversationTranscriptProps) {
  if (renderer) return <BoundConversationTranscript {...rest} reference={renderer === 'reference'} />;
  return <LabResolvedConversationTranscript {...rest} />;
}

/** The live path: production, where the operator may open the parity lab. */
function LabResolvedConversationTranscript(props: Omit<ConversationTranscriptProps, 'renderer'>) {
  const transcriptLab = useTranscriptLab();
  const reference =
    resolveProductionTranscriptRenderer(transcriptLab.enabled ? transcriptLab.renderer : 'off') ===
    'reference';
  return <BoundConversationTranscript {...props} reference={reference} />;
}

function BoundConversationTranscript({
  agent,
  turns,
  freshSession,
  runtime,
  missions,
  allAgents,
  conversationKey = null,
  onResendUnwitnessed,
  onDismissUnwitnessed,
  speechPlaybackByTurn,
  onPlaySpeech,
  onPauseSpeech,
  onResumeSpeech,
  onSkipSpeech,
  loadEarlier = null,
  holdingByRow,
  deviceNotices = EMPTY_NOTICES,
  reference,
}: Omit<ConversationTranscriptProps, 'renderer'> & { reference: boolean }) {
  const labelFor = useMemo(() => {
    const byEndpoint = new Map(allAgents.map((a) => [a.endpoint, agentDisplayLabel(a)]));
    // A caller may open an agent before its roster projection catches up. Seed
    // the selected one so the transcript still renders its display label.
    if (!byEndpoint.has(agent.endpoint)) byEndpoint.set(agent.endpoint, agentDisplayLabel(agent));
    return (endpoint: AgentEndpoint) => byEndpoint.get(endpoint) ?? endpoint;
  }, [allAgents, agent]);

  // The reduction: one agent, one runtime, keyed by the endpoint that IS the
  // conversation. A room hands the same pane one entry per speaking seat.
  const runtimeBySpeaker = useMemo(
    () => ({ [agent.endpoint]: runtime }),
    [agent.endpoint, runtime],
  );
  /**
   * Row id → the CANONICAL turn that owns this row's retained speech.
   *
   * A row's `id` is this surface's own projection id: `<turnId>:assistant` for a
   * row folded from the durable window, a locally minted id for a live one.
   * Speech is keyed by the ENGINE's `turn_id` — what `audio.segment_available`
   * carries and what the playback authority groups by — so the pane's lookup
   * could never hit, and no message on this surface has ever shown a control.
   * A room states the same reduction in `roomTranscript`; this is a 1:1's.
   *
   * A lookup table rather than rewritten rows: the transcript re-renders on
   * every text delta, and copying every row per delta would churn identities
   * for a fact that has not changed.
   */
  const speechTurnIdByRow = useMemo(() => {
    const byRow = new Map<string, string>();
    for (const turn of turns) {
      if (turn.turnId) byRow.set(turn.id, turn.turnId);
    }
    return byRow;
  }, [turns]);

  const playbackForTurn = useCallback((rowId: string): TurnPlaybackControl | null => {
    // Rows projected before durable identities were carried have no canonical
    // turn; they fall back to their own id rather than guessing one.
    const turnId = speechTurnIdByRow.get(rowId) ?? rowId;
    const playback = speechPlaybackByTurn?.[turnId];
    if (!playback || !onPlaySpeech || !onPauseSpeech || !onResumeSpeech || !onSkipSpeech) return null;
    return {
      ...playback,
      play: () => onPlaySpeech(turnId),
      pause: onPauseSpeech,
      resume: onResumeSpeech,
      skip: () => onSkipSpeech(turnId),
    };
  }, [onPauseSpeech, onPlaySpeech, onResumeSpeech, onSkipSpeech, speechPlaybackByTurn, speechTurnIdByRow]);

  const unconfirmedForTurn = useCallback((rowId: string): UnconfirmedTurnControl | null => {
    if (!onResendUnwitnessed || !onDismissUnwitnessed) return null;
    return {
      resend: () => onResendUnwitnessed(rowId),
      dismiss: () => onDismissUnwitnessed(rowId),
    };
  }, [onDismissUnwitnessed, onResendUnwitnessed]);

  const holdingForTurn = useCallback(
    (rowId: string): TurnHolding | null => holdingByRow?.get(rowId) ?? null,
    [holdingByRow],
  );

  if (reference) {
    return (
      <ReferenceTranscriptPane
        agent={agent}
        turns={turns}
        freshSession={freshSession}
        runtime={runtime}
        missions={missions}
        allAgents={allAgents}
        conversationKey={conversationKey}
      />
    );
  }

  return (
    <SovereignTranscriptPane
      turns={turns}
      conversationKey={conversationKey}
      labelFor={labelFor}
      runtimeBySpeaker={runtimeBySpeaker}
      notices={[
        ...deviceNotices,
        ...(turns.some((turn) => (runtime.turnId !== undefined && turn.turnId === runtime.turnId && turn.runtime)) ? [] : runtime.notices),
      ]}
      progress={turns.some((turn) => (runtime.turnId !== undefined && turn.turnId === runtime.turnId && turn.runtime)) ? null : runtime.progress}
      missions={missions}
      emptyState={<ConversationEmptyState agent={agent} freshSession={freshSession} />}
      playbackForTurn={playbackForTurn}
      unconfirmedForTurn={unconfirmedForTurn}
      holdingForTurn={holdingByRow ? holdingForTurn : undefined}
      loadEarlier={loadEarlier}
    />
  );
}

/**
 * What a 1:1 conversation says when nothing has been said. Fire's words, not
 * the widget's — a room says something else, and neither should have to know
 * the other exists (Doctrine 11: copy is app-owned).
 */
function ConversationEmptyState({
  agent,
  freshSession,
}: {
  agent: AgentView;
  freshSession: boolean;
}) {
  const offline = agent.profile === null;
  return (
    <TranscriptEmptyState
      title={offline
        ? 'Unreachable'
        : freshSession
          ? `New session · ${agentDisplayLabel(agent)}`
          : `Floor open · ${agentDisplayLabel(agent)}`}
      body={offline
        ? `No /identity response from ${agent.endpoint}. Is the agent running?`
        : freshSession
          ? 'A fresh session is open. Send the first message when you are ready.'
          : 'The floor is open. Send the first message to begin the intake.'}
    />
  );
}
