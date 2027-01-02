// Lifted from: Saint Elmo Systems
// Mode: shim
// Modifications (was a G file, Fire's generated copy of Saint Elmo's shared widget):
//   1. A `media` slot beside `activity`: the host's image strip (Orca's, @elmo/transcript), drawn under the eyebrow
//      and above the words, in Orca's order for both operator and agent rows. It counts as the row's content, so
//      an image-only turn no longer reads "— no text —". Without `media` the row renders exactly as Fire's.
//   2. An `attachments` slot after an operator's words, where Fire draws an operator's own
//      artifacts ("an attachment belongs under the message that carried it"): the host's buttons for the stored
//      files the message names (Orca's, after the words); it counts as content, as `media` does, so a message of
//      files alone has no "— no text —". Without it the row renders exactly as Fire's.
//   3. The speech controls are small round icon buttons, the voice mode rail's own (24px,
//      the card surface, its hairline and soft drop; the sounding reply's button sunk with the accent underline), each
//      with its word as its name and tooltip; while a reply sounds: pause or resume, the host's playback line (`line`,
//      where it passes one) and stop, spanning about 60% of the text column, the line and stop easing in and out over
//      160ms. The row keeps the worded
//      buttons' height. A speaker's stroke is 1px (was 2px); the words keep their place.
//   4. ("It's leftovers from the past") The person's own turns are labelled YOU, as Orca labels the
//      person's own messages ("You": AiVaultSessionDetails.userRole and dashboardPopout.card.you in Orca 1.4.255's
//      bundle), upper-cased as every label in this eyebrow is. Was OPERATOR.
//   5. (voice-input fix) A `status` slot: the host's state word for the row, last in the eyebrow, in this eyebrow's
//      own tones (the state labels': tertiary, the streaming accent, the failed error). Fire draws a spoken row's
//      life there ("listening", "sending", "not sent", "answered"). Without it the row renders exactly as Fire's.
//   6. (performance fix 1, 10 Dec) A turn that is not complete is still streaming in: its words go to MarkdownView as
//      `growing`, which draws them in blocks and parses again only the last ones. A complete turn draws as before.
//   7. (unsent at the live edge, 12 Dec) `SpeechButton`, the round icon button of modification 3, is exported, so the
//      host's Not sent row draws its Send and Discard with the same button (and none of its own).
//   8. (1 Jan) The line beside an answer takes the focused group's line colour (--group-line). Was the full accent.
import { useEffect, useRef, useState } from 'react';
import { stripAgentMarkers, type AgentEndpoint, type DoorTransportFailure, type Turn } from "./types";
import { MarkdownView } from './MarkdownView';
import { TurnArtifacts } from './TurnArtifacts';
import { ArrowClockwise, ArrowCounterClockwise, CircleNotch, HourglassSimple, Pause, Play, SkipForward, Square, type Icon } from '@phosphor-icons/react';

/**
 * The way out of an unwitnessed row.
 *
 * `observation_lost` leaves the door unable to say whether the engine admitted
 * these words. Both silent answers are lies — forever "sending" claims a
 * dispatch nobody is performing, and deleting claims the engine never heard —
 * so the row states the uncertainty and hands the person the two resolutions
 * only they can choose between. Send again is a NEW gesture (no identity is
 * reused, nothing is retried on the wire); Dismiss withdraws this door's claim
 * once the canonical history has shown them what actually happened.
 */
export type UnconfirmedTurnControl = {
  resend: () => void;
  dismiss: () => void;
};

export type TurnPlaybackControl = {
  state: 'loading' | 'ready' | 'playing' | 'paused' | 'played' | 'stopped' | 'skipped' | 'failed';
  /**
   * Whether this message's speech is a LIVE obligation or recovered history.
   * `ready` means two different things by it: live speech is about to be
   * spoken by the scheduler, recovered speech will never be spoken unless a
   * person names it. Absent where a surface does not carry the distinction.
   */
  source?: 'live' | 'recovered';
  failure?: string;
  play: () => void;
  pause: () => void;
  resume: () => void;
  skip: () => void;
  /** Fire: the next phrase of the sounding reply (beside Pause). */
  next?: () => void;
  /** Fire (modification 3): the host's playback line, drawn between pause/play and stop while the reply sounds. */
  line?: React.ReactNode;
};

/**
 * What the door can truthfully say this device and shared history hold of a
 * row — derived by the door, never stored, and shown QUIETLY: a hover title
 * on every row, and an eyebrow word only where the person has something to
 * know (their words are not accepted yet; shared history lost words they were
 * shown). Acknowledged and syncing rows carry no badge.
 */
export type TurnHolding = {
  /** This device's own store holds at least the words on screen. */
  device: boolean;
  shared: 'acknowledged' | 'pending' | 'unaccepted' | 'heard' | 'not-saved' | 'unverified' | 'unknown';
};

function holdingTitle(holding: TurnHolding): string | undefined {
  const here = holding.device ? 'Saved on this device' : 'Shown here';
  switch (holding.shared) {
    case 'acknowledged': return holding.device ? 'Saved on this device and in shared history' : 'In shared history';
    case 'pending': return `${here} · syncing to shared history`;
    case 'unaccepted': return 'Only on this screen · not accepted yet';
    case 'heard': return 'Heard · the runtime holds it';
    case 'not-saved': return `${here} · not saved to shared history`;
    // Restored here and not yet confirmed by shared history on this page: said
    // as it is, and no more.
    case 'unverified': return here;
    default: return undefined;
  }
}

type Props = {
  turn: Turn;
  /**
   * Who this turn's speaker is called. A resolver rather than a profile map,
   * because a room resolves a name through the session authority's facet join
   * and a 1:1 conversation resolves it through the roster — one seam, two
   * bindings, no second component (ADR-0043, ADR-0101 §8).
   */
  labelFor: (endpoint: AgentEndpoint) => string;
  accentIntent?: 'warm' | 'cool' | 'crimson' | 'neutral';
  /**
   * The room is voicing THIS turn right now, so the eye can follow the voice.
   * A surface with nothing speaking aloud passes nothing.
   */
  reading?: boolean;
  /** Rendered under this row when the speaker is live — see TranscriptPane. */
  activity?: React.ReactNode;
  /** The door's binding to the one playback authority for this durable turn. */
  playback?: TurnPlaybackControl | null;
  /** Present only on a row whose admission this door never witnessed. */
  unconfirmed?: UnconfirmedTurnControl | null;
  /** The door's honest account of where this row is held, where it has one. */
  holding?: TurnHolding | null;
  /** Fire (A3): the row's images, under the eyebrow and above the words; counts as content. */
  media?: React.ReactNode;
  /** Fire (A6): an operator row's stored-file buttons, after its words. */
  attachments?: React.ReactNode;
  renderProse?: (markdown: React.ReactNode) => React.ReactNode;
  /** Fire (modification 5): the host's state word, last in the eyebrow. */
  status?: { word: string; tone?: 'muted' | 'live' | 'error' } | null;
};

const STATUS_TONE: Record<'muted' | 'live' | 'error', string> = {
  muted: 'text-[var(--text-tertiary)]',
  live: 'text-[var(--accent-muted)]',
  error: 'text-[var(--status-error)]',
};

function accentBorder(intent: Props['accentIntent']): string {
  if (intent === 'crimson') return 'border-[var(--status-error)]';
  if (intent === 'cool') return 'border-[var(--text-secondary)]';
  if (intent === 'neutral') return 'border-[var(--border)]';
  return 'border-[var(--group-line)]';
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
 * The eyebrow word for a holding state — only where the person has something
 * to know. `unconfirmed` already says its own sentence, so a row in that state
 * never gets a second word from here.
 */
const HOLDING_LABEL: Partial<Record<TurnHolding['shared'], string>> = {
  unaccepted: 'sending',
  heard: 'heard',
  'not-saved': 'not saved to shared history',
};

function stateTone(state: NonNullable<Turn['state']>): string {
  if (state === 'failed') return 'text-[var(--status-error)]';
  if (state === 'streaming') return 'text-[var(--accent-muted)]';
  return 'text-[var(--text-tertiary)]';
}

function RecordDisclosure({
  record,
  summary,
  className,
  kind,
}: {
  record: unknown;
  summary: React.ReactNode;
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

function NativeWorkRow({ turn }: { turn: Turn }) {
  const { kind, label } = turn.activity!;
  const record = turn.record;
  // The runtime's own word, never translated into a Fire word: a reader seeing
  // `mcpToolCall` can search the runtime's own docs for it, and a kind shipped
  // after this file was written renders exactly as well.
  const what = kind;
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
        className={`mb-[var(--s2)] flex items-baseline gap-[var(--s2)] pl-[var(--s4)] font-display text-label uppercase tracking-widest text-[var(--text-tertiary)]`}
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
      className={`mb-[var(--s2)] pl-[var(--s4)] font-display text-label uppercase tracking-widest text-[var(--text-tertiary)]`}
    />
  );
}

export function SpeakerTurn({ turn, labelFor, accentIntent, reading, activity, playback, unconfirmed, holding, media, attachments, renderProse, status }: Props) {
  // Work first: a row nobody was attributed as saying is not a speaker turn,
  // and giving it a speaker eyebrow would put words in a runtime's mouth.
  if (turn.activity) return <NativeWorkRow turn={turn} />;
  const isOperator = turn.speaker === 'operator';
  const endpoint = typeof turn.speaker === 'object' ? turn.speaker.endpoint : null;
  const hasArtifacts = !!turn.artifacts && turn.artifacts.length > 0;
  const hasMedia = (media !== undefined && media !== null && media !== false) || (isOperator && attachments !== undefined && attachments !== null && attachments !== false);
  // Hide Hermes display directives (MEDIA:<path>, [[audio_as_voice]]) — the
  // media renders as an artifact below, not as a raw path in the transcript.
  const display = stripAgentMarkers(turn.content);

  // A seat the runtime had WORDS for and never reached. Stated in the
  // runtime's own sentence rather than flattened into "failed", which is all
  // `state` can say. A CANONICAL turn (it has a `turnId`) was reached and
  // failed: its words take the place of its missing prose below, beside its
  // activity, rather than relabelling it "unreachable".
  if (turn.error && endpoint && !turn.turnId) {
    return (
      <div className="mb-6 border-l border-[var(--status-error)] pl-[calc(1rem+1px)]">
        <div className="mb-1 font-display text-label uppercase tracking-widest text-[var(--status-error)]">
          {labelFor(endpoint).toUpperCase()} · unreachable
        </div>
        <p className="font-body text-body-md leading-relaxed text-[var(--text-primary)]">{turn.error}</p>
      </div>
    );
  }

  return (
    <div
      title={holding ? holdingTitle(holding) : undefined}
      data-holding-shared={holding?.shared}
      data-holding-device={holding ? String(holding.device) : undefined}
      className={[
        'mb-6',
        isOperator ? '' : `border-l pl-[calc(1rem+1px)] transition-colors ${
          reading
            ? 'border-[var(--status-success)] bg-[var(--surface-muted)] -ml-3 rounded-r-sm pl-[calc(1.75rem+1px)]'
            : accentBorder(accentIntent)
        }`,
      ].join(' ')}
    >
      <div className="mb-1 flex items-baseline gap-2">
        <span
          className={[
            'font-display text-label uppercase tracking-widest',
            reading ? 'text-[var(--status-success)]' : 'text-[var(--text-secondary)]',
          ].join(' ')}
        >
          {endpoint === null ? 'YOU' : labelFor(endpoint).toUpperCase()}
        </span>
        {reading && (
          <span className="font-display text-label uppercase tracking-widest text-[var(--status-success)]">
            · speaking
          </span>
        )}
        {turn.source === 'voice' && (
          <span className="font-display text-label uppercase tracking-widest text-[var(--text-tertiary)]">
            · voice
          </span>
        )}
        {turn.state && (
          <span className={['font-display text-label uppercase tracking-widest', stateTone(turn.state)].join(' ')}>
            · {STATE_LABEL[turn.state]}
          </span>
        )}
        {holding && holding.shared !== 'unknown' && HOLDING_LABEL[holding.shared] && turn.state !== 'unconfirmed' && (
          <span className="font-display text-label uppercase tracking-widest text-[var(--text-tertiary)]">
            · {HOLDING_LABEL[holding.shared]}
          </span>
        )}
        {status && (
          <span data-row-status className={['font-display text-label uppercase tracking-widest', STATUS_TONE[status.tone ?? 'muted']].join(' ')}>
            · {status.word}
          </span>
        )}
      </div>
      {media}
      {/*
        THE ANSWER IS THE THING AT THE BOTTOM.

        The pane follows the foot of the transcript, so whatever an agent's turn
        renders last is what the operator is looking at. Prose first put the
        machinery — the file artifacts, and the live tool block the pane anchors
        under this row — below the reply, so the answer grew upward out of view
        behind its own working and reading it meant scrolling back against the
        follow. Within an AGENT turn the working comes first and the prose comes
        last; the speech control stays with the prose it plays.

        An operator turn keeps its own order: their words are the subject there,
        and an attachment belongs under the message that carried it.
      */}
      {!isOperator && hasArtifacts && (
        <TurnArtifacts artifacts={turn.artifacts!} endpoint={endpoint} />
      )}
      {activity}
      {!isOperator && turn.record !== undefined && turn.record !== null && (
        <RecordDisclosure
          record={turn.record}
          summary={<span>native record</span>}
          className="mt-2 font-display text-label uppercase tracking-widest text-[var(--text-tertiary)]"
        />
      )}
      {display ? (
        // The one global renderer — every brain's prose looks the same here.
        renderProse ? renderProse(<MarkdownView growing={!turn.complete}>{display}</MarkdownView>) : <MarkdownView growing={!turn.complete}>{display}</MarkdownView>
      ) : hasArtifacts || hasMedia ? null : turn.complete && turn.error ? (
        // A failed turn that never spoke, in the runtime's own words (C2b).
        <p className="font-body text-body-md leading-relaxed text-[var(--text-primary)]">{turn.error}</p>
      ) : turn.complete ? (
        // Terminal with no text (errored / audio-only) — don't pulse forever.
        <p className="font-body text-body-md italic leading-relaxed text-[var(--text-tertiary)]">— no text —</p>
      ) : (
        <p className="font-body text-body-md leading-relaxed text-[var(--text-tertiary)]">…</p>
      )}
      {isOperator && attachments}
      {isOperator && hasArtifacts && (
        <TurnArtifacts artifacts={turn.artifacts!} endpoint={endpoint} />
      )}
      {isOperator && turn.record !== undefined && turn.record !== null && (
        <RecordDisclosure
          record={turn.record}
          summary={<span>native record</span>}
          className="mt-2 font-display text-label uppercase tracking-widest text-[var(--text-tertiary)]"
        />
      )}
      {!isOperator && playback && <SpeechPlaybackControls playback={playback} />}
      {unconfirmed && turn.state === 'unconfirmed' && (
        <UnconfirmedTurnControls control={unconfirmed} failure={turn.unwitnessed} />
      )}
    </div>
  );
}

/**
 * The two resolutions of an unwitnessed row, in the transcript's own control
 * vocabulary — the same shape and the same button as a failed speech segment's
 * Retry, because this is the same kind of fact: something the door could not
 * complete, said out loud, with the way forward attached.
 *
 * The sentence is here rather than in `turn.error` because `error` carries what
 * a RUNTIME called a failure, and no runtime called this anything.
 */
/**
 * WHICH hop could not complete, in the door's own words.
 *
 * The old sentence said "the connection dropped" for every case, including the
 * one where this door's own `/api/chat` answered non-OK and the words never
 * reached the engine at all — which sent a person looking at a runtime that
 * was never asked. Each branch names the door's hop and none of them claims a
 * runtime refusal: the engine may have admitted the turn and be answering it.
 */
function unwitnessedSentence(failure?: DoorTransportFailure): string {
  const stillMaybe = 'It may still have been received.';
  if (failure?.kind === 'dispatch_rejected') {
    const status = failure.status ? ` (${failure.status})` : '';
    return `This door could not send it${status}. It did not reach the runtime.`;
  }
  if (failure?.kind === 'socket_closed') {
    return `The wire carrying the answer closed before this was confirmed. ${stillMaybe}`;
  }
  if (failure?.kind === 'dispatch_unanswered') {
    return `Nothing confirmed this was received. ${stillMaybe}`;
  }
  return `The connection dropped before this was confirmed. ${stillMaybe}`;
}

function UnconfirmedTurnControls({
  control,
  failure,
}: {
  control: UnconfirmedTurnControl;
  failure?: DoorTransportFailure;
}) {
  return (
    <div className="mt-3 flex flex-wrap items-center gap-2" aria-label="Unconfirmed message controls">
      <span role="status" className="font-body text-body-sm text-[var(--text-tertiary)]">
        {unwitnessedSentence(failure)}
      </span>
      <button type="button" className={PLAYBACK_BUTTON} onClick={control.resend}>Send again</button>
      <button type="button" className={PLAYBACK_BUTTON} onClick={control.dismiss}>Dismiss</button>
    </div>
  );
}

const PLAYBACK_BUTTON =
  'rounded-sm border border-[var(--border)] px-2 py-1 font-display text-label uppercase tracking-widest text-[var(--text-secondary)] hover:border-[var(--accent)] disabled:cursor-not-allowed disabled:opacity-60';

/**
 * Fire (modification 3): the voice mode rail's round button (control-dock.css, `.se-voice-mode-rail button`):
 * 24px, the card surface with its hairline and soft drop, the secondary tone; hover and keyboard focus light the
 * border and the glyph; a press sinks; a disabled one is quiet. The sounding reply's button is sunk with the accent
 * underline, as the rail's chosen mode is.
 */
const SPEECH_BUTTON = [
  'grid h-[var(--s6)] w-[var(--s6)] flex-none place-items-center rounded-[var(--radius-full)]',
  'border border-[var(--border)] bg-[var(--surface-card)] text-[var(--text-secondary)]',
  'shadow-[0_var(--s1)_var(--s1)_var(--surface-overlay),inset_0_1px_0_var(--border-subtle)]',
  'enabled:hover:border-[var(--border-focus)] enabled:hover:bg-[var(--surface-muted)] enabled:hover:text-[var(--text-primary)]',
  'focus-visible:border-[var(--border-focus)] focus-visible:bg-[var(--surface-muted)] focus-visible:text-[var(--text-primary)] focus-visible:outline-none',
  'enabled:active:bg-[var(--surface-sunken)] enabled:active:shadow-[inset_0_var(--s1)_var(--s1)_var(--surface-overlay)]',
  'data-[sounding]:bg-[var(--surface-sunken)] data-[sounding]:text-[var(--text-primary)]',
  'data-[sounding]:shadow-[inset_0_1px_var(--s1)_var(--surface-overlay),inset_0_-1px_0_var(--accent)]',
  'disabled:cursor-default disabled:border-[var(--border-subtle)] disabled:shadow-none disabled:text-[var(--text-tertiary)]',
  '[&_svg]:h-[var(--icon-md)] [&_svg]:w-[var(--icon-md)]',
].join(' ');

export function SpeechButton({ label, glyph: Glyph, onClick, disabled, sounding, spin }: {
  label: string;
  glyph: Icon;
  onClick?: () => void;
  disabled?: boolean;
  sounding?: boolean;
  spin?: boolean;
}) {
  return (
    <button
      type="button"
      className={SPEECH_BUTTON}
      aria-label={label}
      title={label}
      disabled={disabled}
      data-sounding={sounding ? '' : undefined}
      onClick={onClick}
    >
      <Glyph aria-hidden="true" focusable="false" weight="regular" className={spin ? 'motion-safe:animate-spin' : undefined} />
    </button>
  );
}

/** How long the line and Stop take to ease out once a reply stops sounding (the composer's 160ms). */
const SPEECH_EASE_MS = 160;

export function SpeechPlaybackControls({ playback }: { playback: TurnPlaybackControl }) {
  const failure = playback.state === 'failed' ? playback.failure ?? 'Speech is unavailable.' : null;
  const sounding = playback.state === 'playing' || playback.state === 'paused';
  // While it sounds, the row is pause/play, the line and stop; when it stops, the line and stop stay a moment to fade.
  const lastSounding = useRef<TurnPlaybackControl | null>(null);
  if (sounding) lastSounding.current = playback;
  const [leaving, setLeaving] = useState<TurnPlaybackControl | null>(null);
  useEffect(() => {
    if (sounding) {
      setLeaving(null);
      return;
    }
    const was = lastSounding.current;
    lastSounding.current = null;
    if (!was || globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    setLeaving(was);
    const timer = setTimeout(() => setLeaving(null), SPEECH_EASE_MS);
    return () => clearTimeout(timer);
  }, [sounding]);
  const shown = sounding ? playback : leaving;
  const easing = 'transition-opacity duration-[160ms] ease-out group-data-[leaving]:pointer-events-none group-data-[leaving]:opacity-0';
  return (
    <div
      className="group mt-3 flex flex-wrap items-center [&>button+button]:ml-[var(--s1)]"
      aria-label="Message speech controls"
      data-leaving={!sounding && leaving ? '' : undefined}
    >
      {/* The row keeps the height the worded buttons gave it (a label line, its padding and hairlines), so nothing
          under a reply moves: a strut of no width, centred with the round buttons. */}
      <span aria-hidden="true" className="inline-block w-0 overflow-hidden border-y border-transparent py-1 font-display text-label">{'\u200b'}</span>
      {playback.state === 'loading' ? (
        <SpeechButton label="Loading speech…" glyph={CircleNotch} disabled spin />
      ) : playback.state === 'playing' ? (
        <SpeechButton label="Pause" glyph={Pause} onClick={playback.pause} sounding />
      ) : playback.state === 'paused' ? (
        <SpeechButton label="Resume" glyph={Play} onClick={playback.resume} />
      ) : playback.state === 'ready' ? (
        // A live segment sitting `ready` is OWED a hearing — the scheduler
        // holds it and it will speak on its own. Offering "Play" for it
        // told the operator that a reply already on its way was theirs to
        // start. It stays pressable: a document that has not been granted
        // audio yet needs a gesture, and pressing is that gesture.
        playback.source === 'live'
          ? <SpeechButton label="Queued" glyph={HourglassSimple} onClick={playback.play} />
          : <SpeechButton label="Play" glyph={Play} onClick={playback.play} />
      ) : playback.state === 'failed' ? (
        <SpeechButton label="Retry" glyph={ArrowClockwise} onClick={playback.play} />
      ) : (
        <SpeechButton label="Replay" glyph={ArrowCounterClockwise} onClick={playback.play} />
      )}
      {sounding && playback.next ? <SpeechButton label="Next sentence" glyph={SkipForward} onClick={playback.next} /> : null}
      {/* Pause, the line and stop span about 60% of the text column from its left edge (a full-width line makes the
          pointer travel across the whole pane). */}
      {shown?.line ? <span key="line" className={`flex w-[calc(60%-2*var(--s6))] min-w-0 flex-none ${easing}`}>{shown.line}</span> : null}
      {shown ? (
        <span key="stop" className={`${shown.line ? '' : 'ml-[var(--s1)] '}flex motion-safe:animate-[fm-speech-in_160ms_ease-out] ${easing}`}>
          <SpeechButton label="Stop" glyph={Square} onClick={sounding ? playback.skip : undefined} />
        </span>
      ) : null}
      {failure && (
        <span role="status" className="ml-[var(--s2)] font-body text-body-sm text-[var(--status-error)]">
          {failure}
        </span>
      )}
    </div>
  );
}
