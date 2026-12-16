// Lifted from: Saint Elmo Systems
// Mode: verbatim
// Modifications: none
import type { ReactNode } from 'react';
import { stripAgentMarkers, type AgentProfile, type AgentEndpoint, type Turn } from '@/lib/domain/types';
import { MarkdownView, TurnArtifacts } from '@/shared/transcript-widgets';

type Props = {
  turn: Turn;
  activity?: ReactNode;
  profiles: Map<AgentEndpoint, AgentProfile | null>;
  accentIntent?: 'warm' | 'cool' | 'crimson' | 'neutral';
};

function accentBorder(intent: Props['accentIntent']): string {
  if (intent === 'crimson') return 'border-[var(--status-error)]';
  if (intent === 'cool') return 'border-[var(--text-secondary)]';
  if (intent === 'neutral') return 'border-[var(--border)]';
  return 'border-[var(--accent)]';
}

function speakerEyebrow(turn: Turn, profiles: Map<AgentEndpoint, AgentProfile | null>): string {
  if (turn.speaker === 'operator') return 'OPERATOR';
  const profile = profiles.get(turn.speaker.endpoint);
  return profile?.label.toUpperCase() ?? turn.speaker.endpoint;
}

// A turn recovered from the durable event stream (ADR-0078 Slice 8) instead of
// the completed prose ledger — labeled with the backend's own word, never
// inferred from missing data. `failed`/`interrupted` are terminal; `streaming`
// means a live executor is still producing it (server-confirmed, not assumed).
const STATE_LABEL: Record<NonNullable<Turn['state']>, string> = {
  failed: 'failed',
  interrupted: 'interrupted',
  streaming: 'streaming',
  // Not "failed". This door dispatched the words and never saw them admitted;
  // the engine may well be answering them right now.
  unconfirmed: 'not confirmed',
};

/**
 * The eyebrow line's one typographic voice — the speaker's name and every
 * qualifier beside it (`· voice`, `· failed`, `· sending`) are the same
 * typographic act, so they are the same declaration rather than four copies of
 * it drifting apart.
 */
const EYEBROW = 'font-display text-label uppercase tracking-widest';

function stateTone(state: NonNullable<Turn['state']>): string {
  if (state === 'failed') return 'text-[var(--status-error)]';
  if (state === 'streaming') return 'text-[var(--accent-muted)]';
  return 'text-[var(--text-tertiary)]';
}

/**
 * A row the runtime PRODUCED rather than said — one quiet line, never a bubble.
 *
 * Since provider-runtime ingestion landed (2026-08-29) a native transcript
 * carries the fact of everything the runtime's own store holds: tool calls,
 * tool results, reasoning, attachments, mode changes, sub-agent contexts. On
 * this operator's Claude store that is 92.7% of all content blocks. Rendering
 * each as a speaker turn would bury the conversation inside its own machinery,
 * and dropping them is the data loss the ingestion exists to end.
 *
 * **The record is now here to expand.** The engine's projection boundary used
 * to withhold every non-prose payload, so a row could state what happened and
 * what it was called and that was the whole of it. It no longer does: a row
 * carries the owner's own record, so the line stays a line and the record sits
 * under it, closed, for the reader who wants it.
 */
/**
 * The runtime's own record for one row, closed, under whatever summarises it.
 *
 * ONE disclosure, because there is one record. It was written for activity
 * rows, where the summary is the runtime's kind; a person's own message and a
 * runtime's `userMessage` carry records too — an attachment, an image, a native
 * input kind nobody here has a name for — and a second renderer for those would
 * be two places deciding how a record is shown.
 *
 * The same shape `TranscriptHost` already uses for an unrecognised native
 * event, for the same reason: the summary is what a person reads by default,
 * and the runtime's own words are one click away rather than one road away.
 * Rendered verbatim — this surface does not know, and must not decide, which of
 * a runtime's fields matter.
 */
function RecordDisclosure({
  record,
  summary,
  className,
  kind,
}: {
  record: unknown;
  summary: ReactNode;
  className: string;
  kind?: string;
}) {
  return (
    <details className={className} data-activity-kind={kind}>
      <summary className="flex cursor-pointer items-baseline gap-[var(--s2)]">
        {summary}
      </summary>
      <pre className="mt-[var(--s1)] overflow-x-auto whitespace-pre-wrap break-all font-mono text-mono-sm normal-case tracking-normal">
        {JSON.stringify(record, null, 2)}
      </pre>
    </details>
  );
}

function ActivityRow({ turn }: { turn: Turn }) {
  const { kind, label } = turn.activity!;
  const record = turn.record;
  // The runtime's own word, never translated into a Fire word: a reader seeing
  // `mcpToolCall` can search the runtime's own docs for it, and a kind shipped
  // after this file was written renders exactly as well.
  const what = kind.replace(/[_-]/g, ' ');
  const line = (
    <>
      <span>{what}</span>
      {label && (
        <span className="normal-case tracking-normal text-[var(--text-secondary)]">
          {label}
        </span>
      )}
    </>
  );
  if (record === undefined || record === null) {
    return (
      <div
        className={`mb-[var(--s2)] flex items-baseline gap-[var(--s2)] pl-[var(--s4)] ${EYEBROW} text-[var(--text-tertiary)]`}
        data-activity-kind={kind}
      >
        {line}
      </div>
    );
  }
  return (
    <RecordDisclosure
      record={record}
      summary={line}
      kind={kind}
      className={`mb-[var(--s2)] pl-[var(--s4)] ${EYEBROW} text-[var(--text-tertiary)]`}
    />
  );
}

export function SpeakerTurn({ turn, profiles, accentIntent, activity }: Props) {
  // Work first: a row nobody was attributed as saying is not a speaker turn,
  // and giving it a speaker eyebrow would put words in a runtime's mouth.
  if (turn.activity) return <ActivityRow turn={turn} />;
  const isOperator = turn.speaker === 'operator';
  const endpoint = typeof turn.speaker === 'object' ? turn.speaker.endpoint : null;
  const hasArtifacts = !!turn.artifacts && turn.artifacts.length > 0;
  // Hide Hermes display directives (MEDIA:<path>, [[audio_as_voice]]) — the
  // media renders as an artifact below, not as a raw path in the transcript.
  const display = stripAgentMarkers(turn.content);
  return (
    <div
      className={[
        'mb-6',
        isOperator ? '' : `border-l-2 ${accentBorder(accentIntent)} pl-4`,
        turn.pending ? 'opacity-60' : '',
      ].join(' ')}
      data-pending={turn.pending ? 'true' : undefined}
    >
      <div className="mb-1 flex items-baseline gap-2">
        <span className={`${EYEBROW} text-[var(--text-secondary)]`}>
          {speakerEyebrow(turn, profiles)}
        </span>
        {turn.source === 'voice' && (
          <span className={`${EYEBROW} text-[var(--text-tertiary)]`}>
            · voice
          </span>
        )}
        {turn.state && (
          <span className={[EYEBROW, stateTone(turn.state)].join(' ')}>
            · {STATE_LABEL[turn.state]}
          </span>
        )}
        {turn.pending && (
          // Not yet admitted. The engine is the only admission authority
          // (ADR-0111), so until its receipt arrives these words are this door's
          // optimism — and they say so, rather than reading as a turn that is
          // already in the conversation.
          //
          // The WORD differs by how the words got here, because the two states
          // are genuinely different. A typed row is `sending`: this door still
          // holds it. A spoken row is `heard`: the engine already has the
          // utterance and dispatches it itself on that wire (ADR-0109 §5), so
          // "sending" would name an act this door is not performing. Neither
          // claims admission.
          <span className={`${EYEBROW} text-[var(--text-tertiary)]`}>
            {turn.source === 'voice' ? '· heard' : '· sending'}
          </span>
        )}
      </div>
      {/*
        THE ANSWER IS THE THING AT THE BOTTOM.

        Same law as the sovereign renderer, reached independently — which is the
        only thing that makes this a reference worth comparing against. The pane
        follows the foot, so whatever a turn renders last is what the operator is
        looking at; prose first put the file artifacts BELOW the reply, so the
        answer grew upward out of view behind its own working and reading it
        meant scrolling back against the follow.

        This renderer is reached in production through `?transcriptLab=1` — and
        is the default the moment the lab is open — so a divergence here is a
        second product, not a control.

        An operator turn keeps its own order: their words are the subject there,
        and an attachment belongs under the message that carried it.
      */}
      {!isOperator && hasArtifacts && (
        <TurnArtifacts artifacts={turn.artifacts!} endpoint={endpoint} />
      )}
      {!isOperator && activity}
      {display ? (
        // The one global renderer — every brain's prose looks the same here.
        <MarkdownView>{display}</MarkdownView>
      ) : hasArtifacts ? null : turn.complete && turn.error ? (
        // A failed turn that never spoke, in the runtime's own words (C2b).
        <p className="font-body text-body-md leading-relaxed text-[var(--text-primary)]">{turn.error}</p>
      ) : turn.complete ? (
        // Terminal with no text (errored / audio-only) — don't pulse forever.
        <p className="font-body text-body-md italic leading-relaxed text-[var(--text-tertiary)]">— no text —</p>
      ) : (
        <p className="font-body text-body-md leading-relaxed text-[var(--text-tertiary)]">…</p>
      )}
      {isOperator && hasArtifacts && (
        <TurnArtifacts artifacts={turn.artifacts!} endpoint={endpoint} />
      )}
      {turn.record !== undefined && turn.record !== null && (
        // SPEECH CARRIES A RECORD TOO. A native `userMessage` holding an image
        // beside its words, or a person's own message holding the attachment
        // they sent, is not activity and must not be relabelled as activity to
        // become readable — so the same disclosure sits under the words rather
        // than a second renderer existing for it.
        <RecordDisclosure
          record={turn.record}
          summary={<span>native record</span>}
          className={`mt-[var(--s2)] ${EYEBROW} text-[var(--text-tertiary)]`}
        />
      )}
    </div>
  );
}
