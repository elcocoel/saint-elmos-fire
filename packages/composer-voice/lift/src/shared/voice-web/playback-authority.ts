// Lifted from: Saint Elmo Systems
// Mode: shim
// Modifications (was the original's generated copy; lift/voice-web/ itself stays as it was):
//   1. Play and Replay on every reply: `evictIfNeeded` past the 200-item
//      bound no longer removes a finished item that has a durable name (`speechId`). It keeps its place, and
//      only decoded audio is released, oldest finished first, once more than the bound is held; Replay fetches
//      it again (`replay` / `replayTurn` already fetch a byte-less item). An unnamed item, which nothing could
//      fetch again, is still removed as before. In a long chat the recovered history used to fill the bound and
//      every reply heard live was removed on the next admission, with its Play/Replay.
//   2. Smooth edges (the user heard clicks at phrase edges): each buffer
//      goes in and out through its own gain (`currentEdge`, a 1 ms time constant, about 5 ms): `start` ramps it in
//      from silence (a resume from an offset no longer starts mid-word at full level), `stopCurrentNode` ramps it to
//      silence and stops the buffer 5 ms later (Stop, pause, skip, a chat switch), and mute (`applyGain`) ramps the
//      output down instead of stepping it to 0. The engine fades each Chatterbox phrase's last 10 ms (b425efe).
//   3. Per-message Replay (Fire v0.1, voice round 3; the user: "Replay doesn't always play the specific message
//      it's sitting under"): `SpeechIdentity.messageId`, the assistant message a phrase is from (an Orca turn can
//      hold several), enriched like the other identity fields; `speechMessageKey`, `replayMessage` and
//      `skipMessage` play and skip one message's phrases (an item without a messageId is its turn's, as in Fire).
//      `replayTurn`, `skipTurn` and Stop's per-turn decision are Fire's.
//   4. Pause holds, and a reply steps by sentence: `nextReadyFor` stepped
//      over a paused phrase and started the next phrase of the same message at once, so Pause acted as "next
//      sentence" on any reply of two phrases or more; a paused phrase now holds its own turn (the rest of its reply
//      and the turn's later replies; a later turn still speaks), and Play on another reply (`replayMessage`) ends the
//      paused one. `seekMessage` plays a message from the start of any of its phrases (the playback line under a
//      reply) and `stepMessage` moves the sounding one by a phrase (back from the first starts it again, on from the
//      last ends it); a paused message moves and stays paused. `messagePhrases` and `soundingProgress` let the line
//      draw a message's phrases and where the sounding one is.
//   5. Replay renders again ("we don't have to keep copies of waveform audio
//      lingering around"): a phrase's decoded audio is dropped as soon as it is completed, stopped, skipped or
//      failed (`transition`), so Replay always asks the engine for a fresh render from the text, and asks one or two
//      phrases ahead of what is playing (`requestAudio`, `topUpReplayFetches`), never all at once.
//   6. Jumping around a replay stays responsive: a read for a phrase nobody wants any
//      more is called off (`fetchAbort`, the fetcher's `signal`; the engine drops the render), a jump asks for the
//      phrase jumped to first, and what one Replay rendered stays for that Replay only (`replayKept`): jumping back
//      is instant, and it goes when the message has nothing left to play or Replay is pressed again.
//   7. Replay plays the whole message ("The replay should replay the entire message and re-render
//      it ... There's no reason to couple that with what played live."): `replayMessage` first asks the engine for every
//      phrase of the message (`setSpeechLister`, bound by speech-recovery like the fetcher), admits any the page never
//      held (commentary dropped at a turn's settle, a muted reply), then renders each again in order. What happened live
//      (heard, dropped, cut, failed) decides nothing.
//   8. Route changes (28 Nov): renew between phrases on devicechange, interruption or unexpected suspension,
//      and after a recovered microphone takes the route; resume the old phrase without stopping it.
//   9. A failure is never silent (9 Dec: a Replay stopped early and nothing anywhere said why): every phrase the page
//      can't play is reported (`setSpeechFailureReporter`, bound by speech-recovery to the engine's log, and the
//      console) with its key, its reason and the error. A phrase someone asked to hear is fetched once more before
//      its failure ends the message's replay; it then shows as failed (Retry, and the reason, under the reply).
//      Ending the replay no longer starts and cancels a read for every later phrase on its way. And Replay names
//      each phrase it holds without its message from the engine's list (`replayMessage`): a phrase known only by
//      its turn played with no message, so Replay under a reply played only what had played live.
//  10. Play and Resume wait for the user to finish: a phrase someone asked to hear (Play, Replay, Resume, a place on
//      the speech line) took the floor with the user's utterance still open; the mic stopped streaming, the utterance
//      never ended, and no talk-over of the reply was heard. Before such a phrase claims the floor, `pump` asks the
//      engine (`setFloorAsker`, bound by speech-recovery) and claims when it answers, by the rule live phrases have.
//      A live phrase was already held there, so it claims as before. Stop, Pause or leaving the chat ends the wait;
//      an engine that can't answer never keeps a phrase silent. `waitingMessage` names the message waiting.
//  11. What a missed talk-over needs in the log: `replyStart` says how the sounding reply started (live, Play, Resume)
//      and when, and Pause and Resume are each noted once (`setPlaybackNoter`, bound by speech-recovery to the engine's
//      log). Notes only: nothing waits for them and nothing reads them back.
'use client';
import { connectionMeasurements } from "./connection-measurements";
import { subscribeMicRecovery } from "./mic-bus";

/**
 * THE playback authority — INTERACTION layer, one per application.
 *
 * Every piece of playable speech in a door passes through this module: the voice
 * socket's live stream, a conversation's out-of-band reply audio, a group
 * conversation's attributed rows, and a segment recovered from the durable log
 * after a refresh. There is one admission ledger, one order, one floor, one
 * scheduler and one sealed state machine. Nothing else may start, stop, clear,
 * replace, reorder, or complete speech.
 *
 * WHY THIS EXISTS. Before it, three lifecycles disagreed about the same sound:
 * an engine-side cancellation watermark, a browser-side `playbackSuppressed`
 * boolean, and the floor's own `outputTurnGenerations`. None knew about the
 * other two, and each could silently discard a whole utterance. The measured
 * consequences were three distinct whole-reply losses on 2026-08-16.
 *
 * ── THE SEALED LIFECYCLE ────────────────────────────────────────────────────
 *
 *   queued ─▶ fetching ─▶ ready ─▶ playing ⇄ paused ─▶ completed
 *      │          │         │         │
 *      └──────────┴─────────┴─────────┴──▶ stopped ──▶ (ready, on replay)
 *      │          │         │         │
 *      └──────────┴─────────┴─────────┴──▶ skipped ──▶ (ready, on replay)
 *      └──────────┴─────────┴─────────┴──▶ failed
 *
 * `stopped` and `skipped` are NOT deletions. A person stopping playback ends
 * the sound, never the speech: the item stays in the ledger and can be played
 * again. That single rule is what makes Stop safe — it has nothing left to
 * poison, because it destroys nothing.
 *
 * ── DEDUPE ─────────────────────────────────────────────────────────────────
 *
 * Identity is the durable authority's own, never one minted here:
 *   - `sequence`  (the durable event's session-unique order) when present,
 *   - else `speechId` (the durable `event_id`),
 *   - else a content/arrival id for speech that has no durable home.
 *
 * The live socket and a cursor recovery therefore name the SAME item, so audio
 * heard live is never heard twice — the precondition for keeping a fast path
 * and a durable path at the same time.
 *
 * ── SCHEDULING ─────────────────────────────────────────────────────────────
 *
 * `pump()` runs after EVERY state change — admission, decode, drain, grant,
 * stop, focus change, context resume. A floor that frees is an event, not a
 * dead end. The previous arbiter only ever claimed the floor at the instant a
 * chunk arrived, so a reply queued behind another conversation waited forever.
 */

export type PlaybackState =
  | 'queued'
  | 'fetching'
  | 'ready'
  | 'playing'
  | 'paused'
  | 'stopped'
  | 'skipped'
  | 'completed'
  | 'failed';

/** Why playback ended. Recorded, never guessed — `barge` and `operator` are
 *  different facts even where they currently share a policy. */
export type PlaybackEndReason =
  | 'operator'
  | 'barge'
  | 'skip'
  | 'teardown'
  | 'replaced'
  /** The operator moved to a different conversation while this one was audible.
   *  Nobody declined the reply — they simply stopped looking at it — so it is
   *  recorded as its own fact rather than borrowed from `operator`. */
  | 'unfocused';

export type SpeechSource = 'live' | 'recovered';

export type SpeechIdentity = {
  /** The durable event's session-unique order. THE dedupe key when present. */
  sequence?: number;
  /** The durable `event_id` — the fetch handle for recovery. */
  speechId?: string;
  turnId?: string;
  /** Fire (modification 3): the assistant message this phrase is from, within its turn. */
  messageId?: string;
  /** The engine's playback generation. Mirrored, never minted here. */
  generation?: number;
};

export type SpeechItem = {
  readonly key: string;
  readonly conversationKey: string;
  readonly identity: SpeechIdentity;
  /** Upgradable by the authority alone: a live arrival for a recovered
   *  byte-less item makes it live (the wire lost the commit race, not the
   *  segment). Every exported read hands out `Readonly<SpeechItem>`. */
  source: SpeechSource;
  readonly voicingId?: string;
  /** Monotonic: a later transport may state the last-chunk fact; none may unsay it. */
  terminal: boolean;
  /** Durable `sequence` when known; otherwise a monotonic arrival ordinal.
   *  Live and recovered copies of one segment share it by construction. */
  readonly order: number;
  state: PlaybackState;
  buffer: AudioBuffer | null;
  /** The read in flight (modification 6): aborted when nobody wants its phrase any more. */
  fetchAbort?: AbortController;
  failure?: string;
  endReason?: PlaybackEndReason;
};

export type PlaybackObservers = {
  onFloorChange: (conversationKey: string | null) => void;
  onQueueChange: (conversationKey: string, hasItems: boolean) => void;
  /** Whether this conversation has playback a person could stop RIGHT NOW —
   *  sounding, held, or decoded and waiting. It follows the sound, so a silent
   *  gap between two spoken chunks retires it and the next chunk brings it
   *  back; it is never a claim that more output might still arrive. */
  onOutputTurnChange: (conversationKey: string, active: boolean) => void;
  /** Any admitted item changed state. The door renders honest per-message
   *  status (generating / ready / playing / stopped / failed) from this. */
  onItemChange?: (item: Readonly<SpeechItem>) => void;
};

type ReadingObserver = (conversationKey: string, voicingId: string | null) => void;

/** Asked by the scheduler, at run time, never captured at admission. Sampling
 *  focus when a chunk arrived is what stranded late audio permanently. */
export type FocusResolver = (conversationKey: string) => boolean;

/** Fetch the bytes of a durable segment. Injected by the door so this module
 *  carries no route, no auth and no product vocabulary. */
export type SpeechFetcher = (item: Readonly<SpeechItem>, signal?: AbortSignal) => Promise<ArrayBuffer | null>;

/** Modification 7: every phrase of the turn `phrase` is from, as the engine lists it now; null when it cannot say. */
export type SpeechLister = (phrase: Readonly<SpeechItem>) => Promise<SpeechIdentity[] | null>;

/** Modification 9: one phrase the page could not play, and whether it is fetched once more. */
export type SpeechFailureReport = { reason: string; detail?: string; attempt: number; retrying: boolean };
export type SpeechFailureReporter = (item: Readonly<SpeechItem>, report: SpeechFailureReport) => void;

const DUCK_GAIN = 0.15;
const DUCK_RAMP_S = 0.06;
/** Bounded per conversation. Overflow evicts the oldest TERMINAL item and is
 *  reported, never silent — an unbounded ledger is a leak, and a silent drop is
 *  the failure this module exists to end. */
const MAX_ITEMS_PER_CONVERSATION = 200;
/** How long a byte read may hold the queue's line before it becomes a visible
 *  failure. Generous — a slow network must not look like a fault — but finite,
 *  because "eventually played, skipped, or visibly failed" admits no third
 *  outcome. The door's own fetch carries the same bound as an AbortSignal. */
const FETCH_DEADLINE_MS = 15_000;

let audioCtx: AudioContext | null = null;
let floorHolder: string | null = null;
let currentKey: string | null = null;
let currentSource: AudioBufferSourceNode | null = null;
let currentStartedAt = 0;
/** Set while we deliberately stop a node, so its `onended` is not read as a
 *  natural completion. Acting on the node and on the item in one tick without
 *  this is how a stop reported itself as a finished utterance. */
let stoppingCurrent = false;
let arrivalOrdinal = 0;

const items = new Map<string, SpeechItem>();
/** Monotonic admissions per conversation. It is what tells one Stop EPISODE
 *  from the next without a latch: an episode ends when new speech is admitted,
 *  not when a timer expires and not when a boolean is cleared. */
const admissions = new Map<string, number>();
const outputGains = new Map<string, GainNode>();
const mutedEndpoints = new Set<string>();
const duckedEndpoints = new Set<string>();
const observers = new Set<PlaybackObservers>();
const readingObservers = new Set<ReadingObserver>();
const readingByEndpoint = new Map<string, string | null>();
/** The memo of what the door was last TOLD about stoppable playback, so the
 *  observer stays edge-triggered. Not a lifecycle: nothing sets it but
 *  {@link refreshStoppablePlayback}, which reads the ledger.
 *
 *  A `completedOutputTurns` set lived beside it — the SOURCE saying it had
 *  finished sending, and the only thing that could retire the Stop control. It
 *  was one-shot: the first retirement it caused deleted it, and any later
 *  decode re-opened the flag it had gated, so the control could reach a state
 *  nothing was able to close. It is gone; retirement follows the sound. */
const activeOutputTurns = new Set<string>();
/** One-shot grants from a door's selection act, and the segments a person has
 *  explicitly asked to hear again. */
const explicitGrants = new Set<string>();
const grantedItems = new Set<string>();
/** Resume offsets belong to the playback item, never to a component. A
 * BufferSource cannot be paused, so pause records elapsed context time and a
 * fresh source resumes from that exact offset. */
const playbackOffsets = new Map<string, number>();
// Fire v0.1: each buffer comes in and goes out through its own gain, over about 5 ms (a 1 ms time
// constant). Stopped mid-word (Stop, pause, a chat switch) or resumed from an offset, it otherwise steps between
// silence and sound: a click.
const EDGE_TIME_CONSTANT_S = 0.001;
let currentEdge: GainNode | null = null;
//
// THERE IS NO CLIENT-SIDE SUPPRESSION WATERMARK, and there must never be one.
//
// A `stoppedGeneration` map lived here. It mirrored the engine's playback
// generation per CONVERSATION and admitted any segment at or below it straight
// to `stopped`. The premise was wrong in one word: the engine's generation is
// scoped to a SOCKET — `WebVoicePipeline` is constructed per `/ws` connection
// and `_begin_tts_generation` starts from zero every time — while a
// conversation key outlives every socket it ever had. So after a Stop at
// generation 3, the next socket's generations 1, 2, 3 were all silently
// stopped, with no path in the codebase that could ever clear it. That is
// `playbackSuppressed` again, stricter and permanent.
//
// Nothing replaces it, because nothing needs to. "This generation may not be
// heard" is the ENGINE's fact and the engine already enforces it where it
// matters: `_send_tts` withholds the whole render, and `_send_media_bytes`
// re-checks `_tts_cancelled` before every chunk, so a cancelled generation
// never reaches this module at all. A transfer already in flight when the stop
// lands is abandoned by the session (`mediaAssembler.abandon`), so it never
// becomes a segment either. A mirror here could only ever be a SECOND
// suppression authority — the exact thing the invariants forbid.

let focusResolver: FocusResolver = () => false;
/**
 * The conversation the operator is looking at, when a surface can NAME it.
 *
 * The predicate above answers "is this one focused?", which is everything the
 * scheduler needs to decide what may START. It cannot answer "has focus moved
 * ELSEWHERE?", and that is the question a departure asks — so a conversation
 * that was already sounding when the operator left it kept sounding, and a grant
 * minted for it stayed a standing permission to speak.
 *
 * `null` means no surface has named one. The rules below then stay dormant and
 * the predicate governs alone, exactly as it always has.
 */
let focusedKey: string | null = null;
let speechFetcher: SpeechFetcher | null = null;
let speechLister: SpeechLister | null = null;
/** Modification 9: the failure reporter, and how many times each phrase has failed since it was last asked for. */
let failureReporter: SpeechFailureReporter | null = null;
const failedAttempts = new Map<string, number>();
/** Modification 10: answers when the user is not speaking. */
export type FloorAsker = (conversationKey: string, signal: AbortSignal) => Promise<void>;
let floorAsker: FloorAsker | null = null;
let floorWait: { key: string; messageKey: string; itemKey: string; abort: AbortController } | null = null;
let freeFloor: string | null = null; // the chat whose question was just answered
/** Modification 7: a Replay press waiting on the engine's list, per conversation. Stop, Skip or a newer press ends it. */
const pendingReplays = new Map<string, symbol>();

// A null-focus departure is not always real. React runs an effect's cleanup
// before EVERY re-run of that effect — for any dependency change, not only
// an actual departure — and useSwitchBoardVM's focus effect names null on
// cleanup, then (synchronously, in the same stack) names a focus again when
// the re-run's dependencies still resolve to the same conversation. Retiring
// on that null stopped a reply nobody left. A real departure (Home, a hidden
// floor, unmount) has nothing arrive after it to say otherwise, so the check
// below is deferred one microtask — the smallest gap that lets a same-stack
// re-affirmation cancel it — and only then does it retire.
let pendingDeparture: number | null = null;
let departureToken = 0;

export function setFocusResolver(resolver: FocusResolver): void {
  focusResolver = resolver;
  pump();
}

/**
 * Name the conversation the operator is looking at — THE focus fact.
 *
 * One conversation is audible: the one in view. The WHOLE key names it — a door
 * whose keys compose two identities must pass both, because a move within one
 * half of that key is as much a departure as a move between halves, and a rule
 * written against a prefix would silence neither. Naming a new one retires every
 * other conversation's standing to be heard: its stale grants are dropped and,
 * through the scheduler, its sound is stopped. It ends SOUND only — every
 * segment stays in the ledger, replayable (ADR-0127 §6), and the conversation
 * behind it goes on reasoning, producing and committing speech, socket warm.
 *
 * It is not a second focus authority. It sets the same resolver the scheduler
 * has always asked, so there remains exactly one answer, asked at schedule time.
 */
export function setFocusedConversation(conversationKey: string | null): void {
  focusedKey = conversationKey;
  if (conversationKey !== null) {
    // Naming a focus — any focus, not only the one just departed — cancels a
    // departure this function deferred a moment ago: only a real departure
    // leaves nothing to cancel it with (see the null branch below).
    pendingDeparture = null;
    focusResolver = (candidate) => candidate === conversationKey;
    // A grant is the door saying "this one, now" — never "this one, from now
    // on". It cannot outlive the operator moving on.
    for (const granted of [...explicitGrants]) {
      if (granted !== conversationKey) explicitGrants.delete(granted);
    }
  } else {
    // Un-naming restores the dormant default, symmetrically. Naming rewrote
    // the resolver; leaving that answer behind kept it pointing at the
    // DEPARTED conversation, whose late live audio could then claim the floor
    // ambiently while nobody was looking at it. With no surface naming a
    // focus, explicit grants are the only path to sound — for every
    // conversation alike. (A surface that owns a predicate regime installs it
    // via setFocusResolver after this, as it always could.)
    focusResolver = () => false;
    // A REAL departure, not the dormant default this module starts in:
    // Home, a hidden floor, unmount and an unresolved selection all reach
    // here by explicitly naming null (never by nobody having called this
    // function yet — the dormant case never runs this branch at all). The
    // sounding holder just lost the only thing that could still license it
    // to speak unseen. An explicit grant still held for it IS the
    // board-meeting regime — a standing permission minted before this
    // departure to keep speaking through it — and must survive; with none,
    // nothing licenses this conversation to keep sounding with no viewer, so
    // it retires the same one way everything else does (ADR-0127) — but not
    // before giving a same-stack re-affirmation (an unrelated re-render, not
    // a departure) the chance to cancel it, per the module-level note above.
    if (floorHolder !== null && !explicitGrants.has(floorHolder)) {
      const holder = floorHolder;
      const token = ++departureToken;
      pendingDeparture = token;
      queueMicrotask(() => {
        if (pendingDeparture !== token) return;
        pendingDeparture = null;
        if (floorHolder === holder && !explicitGrants.has(holder)) {
          retireAudibility(holder);
        }
      });
    }
  }
  pump();
}

export function setSpeechFetcher(fetcher: SpeechFetcher | null): void {
  speechFetcher = fetcher;
  pump();
}

export function setFloorAsker(asker: FloorAsker | null): void {
  floorAsker = asker;
}

/** Modification 11: told once for each Pause and each Resume that did something. */
export type PlaybackNoter = (item: Readonly<SpeechItem>, event: 'paused' | 'resumed') => void;
let playbackNoter: PlaybackNoter | null = null;
export function setPlaybackNoter(noter: PlaybackNoter | null): void {
  playbackNoter = noter;
}
function notePlayback(item: SpeechItem, event: 'paused' | 'resumed'): void {
  try {
    playbackNoter?.(item, event);
  } catch {
    // a note may never reach the sound
  }
}

/** Modification 11: how the reply that sounds (or last sounded) started, and when. */
export type ReplyStart = { how: 'live' | 'play' | 'resume'; at: number };
let lastStart: (ReplyStart & { conversationKey: string; message: string; order: number }) | null = null;
export function replyStart(conversationKey: string): ReplyStart | null {
  return lastStart?.conversationKey === conversationKey ? { how: lastStart.how, at: lastStart.at } : null;
}
function noteStart(item: SpeechItem): void {
  const message = speechMessageKey(item.identity) ?? item.key;
  const same = lastStart?.conversationKey === item.conversationKey && lastStart.message === message;
  // The next phrase of the same reply is the same start; one phrase again, or an earlier one, is a new press.
  if (same && item.order > lastStart!.order) {
    lastStart!.order = item.order;
    return;
  }
  const how = playbackOffsets.has(item.key) ? 'resume' : grantedItems.has(item.key) ? 'play' : 'live';
  lastStart = { how, at: Date.now(), conversationKey: item.conversationKey, message, order: item.order };
}

export function setSpeechLister(lister: SpeechLister | null): void {
  speechLister = lister;
}

/** Modification 9: where a phrase the page could not play is reported (the engine's log); the console always hears it. */
export function setSpeechFailureReporter(reporter: SpeechFailureReporter | null): void {
  failureReporter = reporter;
}

export function subscribePlaybackObservers(next: PlaybackObservers): () => void {
  observers.add(next);
  return () => {
    observers.delete(next);
  };
}

export function subscribeReadingObservers(observer: ReadingObserver): () => void {
  readingObservers.add(observer);
  return () => {
    readingObservers.delete(observer);
  };
}

function notifyFloor(conversationKey: string | null): void {
  for (const observer of [...observers]) observer.onFloorChange(conversationKey);
}

function notifyQueue(conversationKey: string): void {
  // The chip answers "is audio owed a hearing?", not "does the ledger hold
  // rows?" — retained history is reachable through Replay, never through this.
  const hasItems = owedHearingFor(conversationKey).length > 0;
  for (const observer of [...observers]) observer.onQueueChange(conversationKey, hasItems);
}

function notifyItem(item: SpeechItem): void {
  for (const observer of [...observers]) observer.onItemChange?.(item);
}

function notifyReading(conversationKey: string, voicingId: string | null): void {
  if ((readingByEndpoint.get(conversationKey) ?? null) === voicingId) return;
  readingByEndpoint.set(conversationKey, voicingId);
  for (const observer of [...readingObservers]) observer(conversationKey, voicingId);
}

/**
 * IS THERE SOUND HERE A PERSON COULD STOP, RIGHT NOW?
 *
 * The one question the Stop control asks, answered from the ledger every time
 * it could have changed. It replaced an open/closed FLAG whose only key was a
 * one-shot `completedOutputTurns` token — a per-conversation aggregate that the
 * first retirement it caused threw away, while the flag it gated could be
 * re-opened by any later decode. That is what left Stop on screen with nothing
 * able to close it, and it is unreachable now because there is nothing to
 * consume: the answer is recomputed, never remembered.
 *
 * It also stops conflating "there is audio here you can stop" with "the source
 * has not said it finished sending". The second is a claim about the FUTURE.
 * No button acts on it, and holding the control up for it is what kept Stop
 * alive through a silent tool gap in which nothing was playing or queued.
 *
 * WHAT COUNTS. Exactly the states a Stop would act on, for items the scheduler
 * would actually play:
 *
 *   · `playing` — sounding now;
 *   · `paused`  — held, not ended; a person who paused may still end it;
 *   · `ready` / `fetching` — decoded and waiting, or fetching bytes a person
 *     explicitly asked for.
 *
 * `queued` is deliberately absent, and it is the one state where "stoppable"
 * and "would be stopped" differ. It is the window between bytes arriving and
 * `decodeAudioData` answering, and a chunk that turns out undecodable must
 * never have fabricated a control that stops nothing — a pinned law, and the
 * reason the flag was raised at decode rather than at admission.
 *
 * Eligibility carries over unchanged: retained history nobody asked for is not
 * owed a hearing (I4) and is not stoppable either. It offers Replay.
 */
function stoppablePlaybackFor(conversationKey: string): boolean {
  for (const item of items.values()) {
    if (item.conversationKey !== conversationKey) continue;
    if (!autoplayEligible(item)) continue;
    if (
      item.state === 'playing' ||
      item.state === 'paused' ||
      item.state === 'ready' ||
      item.state === 'fetching'
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Re-ask the question and tell the door only when the answer changed.
 *
 * `activeOutputTurns` is no longer a lifecycle flag anybody sets; it is the
 * memo of what the door was last told, so the observer stays edge-triggered
 * and every existing binding is untouched.
 */
function refreshStoppablePlayback(conversationKey: string): void {
  const active = stoppablePlaybackFor(conversationKey);
  if (active === activeOutputTurns.has(conversationKey)) return;
  if (active) activeOutputTurns.add(conversationKey);
  else activeOutputTurns.delete(conversationKey);
  for (const observer of [...observers]) observer.onOutputTurnChange(conversationKey, active);
}

function transition(item: SpeechItem, state: PlaybackState, endReason?: PlaybackEndReason): void {
  if (item.state === state) return;
  const was = item.state;
  item.state = state;
  // Modification 6: a read nobody wants any more is called off (a skip, a stop, a jump away), so the engine starts on
  // the phrase the person jumped to at once instead of rendering what they left behind.
  if (was === 'fetching' && state !== 'ready' && state !== 'playing' && state !== 'paused') abortFetch(item);
  // Modification 5: no waveform copy lingers. A phrase's audio is dropped once it has been heard (or stopped, skipped,
  // failed); Replay renders it again from its text. An unnamed phrase has nothing to render again, so it keeps its own.
  if (
    item.buffer !== null && item.identity.speechId && !replayKept.has(item.key) &&
    (state === 'completed' || state === 'stopped' || state === 'skipped' || state === 'failed')
  ) {
    item.buffer = null;
  }
  if (endReason) item.endReason = endReason;
  notifyItem(item);
  notifyQueue(item.conversationKey);
  // THE one choke point every playback state passes through, which is why the
  // Stop control can be a derivation rather than a lifecycle anyone maintains.
  // Admission, decode, start, drain, stop, skip, pause, resume and failure all
  // land here, so there is no edge at which the answer can go stale.
  refreshStoppablePlayback(item.conversationKey);
  topUpReplayFetches(item.conversationKey);
  releaseReplayIfIdle(item);
}

/**
 * Modification 6: what one Replay has rendered stays for that Replay only, so jumping back along the line is instant.
 * It goes when the message has nothing left to play (it ended, or was stopped) and when Replay is pressed again, which
 * renders everything anew. Live audio is dropped once played, as before.
 */
const replayKept = new Set<string>();

function releaseReplayIfIdle(item: SpeechItem): void {
  if (replayKept.size === 0) return;
  const message = speechMessageKey(item.identity);
  const mine = itemsFor(item.conversationKey).filter((entry) => speechMessageKey(entry.identity) === message);
  if (!mine.some((entry) => replayKept.has(entry.key))) return;
  const active = mine.some((entry) => ['playing', 'paused', 'ready', 'queued', 'fetching'].includes(entry.state));
  if (active) return;
  for (const entry of mine) {
    if (replayKept.delete(entry.key)) entry.buffer = null;
  }
}

function abortFetch(item: SpeechItem): void {
  const controller = item.fetchAbort;
  item.fetchAbort = undefined;
  controller?.abort();
}

/**
 * Modification 5: Replay asks the engine for one or two phrases ahead of what is playing, never all at once (the
 * engine renders one at a time, so a burst of N waits N renders and the later ones time out). A phrase Replay wants
 * waits `queued` and is requested, in order, whenever fewer than REPLAY_AHEAD requested phrases are still waiting
 * to be heard.
 */
const REPLAY_AHEAD = 2;
const wantedAudio = new Set<string>();
const requestedAudio = new Set<string>(); // started by Replay, until heard or ended
let toppingUp = false;

function requestAudio(item: SpeechItem): void {
  failedAttempts.delete(item.key); // modification 9: each press gets its own second try
  wantedAudio.add(item.key);
  if (item.state !== 'queued') transition(item, 'queued');
  else topUpReplayFetches(item.conversationKey);
}

function topUpReplayFetches(conversationKey: string): void {
  if (toppingUp || (wantedAudio.size === 0 && requestedAudio.size === 0)) return;
  toppingUp = true;
  try {
    const owned = itemsFor(conversationKey);
    let ahead = owned.filter(
      (entry) => requestedAudio.has(entry.key) && (entry.state === 'fetching' || (entry.state === 'ready' && entry.buffer !== null)),
    ).length;
    for (const entry of owned) {
      if (ahead >= REPLAY_AHEAD) break;
      if (!wantedAudio.has(entry.key) || entry.state !== 'queued') continue;
      wantedAudio.delete(entry.key);
      requestedAudio.add(entry.key);
      replayKept.add(entry.key);
      transition(entry, 'fetching');
      void fetchInto(entry);
      ahead += 1;
    }
    for (const key of [...wantedAudio]) {
      const entry = items.get(key);
      if (!entry || (entry.state !== 'queued' && entry.state !== 'fetching' && entry.state !== 'ready')) wantedAudio.delete(key);
    }
    for (const key of [...requestedAudio]) {
      const entry = items.get(key);
      if (!entry || (entry.state !== 'fetching' && !(entry.state === 'ready' && entry.buffer !== null))) requestedAudio.delete(key);
    }
  } finally {
    toppingUp = false;
  }
}

// ── identity ────────────────────────────────────────────────────────────────

/** THE dedupe key. Prefers the durable authority's own order, then its event
 *  id, and only then falls back to arrival — so live and recovered copies of a
 *  committed segment collapse to one item, and uncommitted speech (an ephemeral
 *  socket has no canonical session) can never be mistaken for one. */
export function speechKey(conversationKey: string, identity: SpeechIdentity): string {
  if (typeof identity.sequence === 'number' && Number.isFinite(identity.sequence)) {
    return `${conversationKey}#seq:${identity.sequence}`;
  }
  if (identity.speechId) return `${conversationKey}#id:${identity.speechId}`;
  return `${conversationKey}#arrival:${++arrivalOrdinal}`;
}

// ── audio context ───────────────────────────────────────────────────────────

let playbackLifecycleOff: (() => void) | null = null;
let resumingContext: AudioContext | null = null;

function watchPlaybackContext(ctx: AudioContext): void {
  playbackLifecycleOff?.();
  const devices = typeof navigator === 'undefined' ? undefined : navigator.mediaDevices;
  const onRoute = () => { if (audioCtx === ctx) { renewAudioContext(); pump(); } };
  const onState = () => {
    if (audioCtx !== ctx) return;
    const state = ctx.state as string; // WebKit also reports `interrupted`.
    // Playback never deliberately suspends: pause/mute operate on sources/gains.
    if (state === 'interrupted' || state === 'suspended') onRoute();
    else if (state === 'running') pump();
  };
  const offMic = subscribeMicRecovery(onRoute);
  devices?.addEventListener?.('devicechange', onRoute);
  ctx.addEventListener?.('statechange', onState);
  playbackLifecycleOff = () => {
    offMic();
    devices?.removeEventListener?.('devicechange', onRoute);
    ctx.removeEventListener?.('statechange', onState);
  };
}

export function ensureAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  if (!audioCtx) {
    const AC =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AC) return null;
    audioCtx = new AC();
    watchPlaybackContext(audioCtx);
  }
  const ctx = audioCtx;
  const state = ctx.state as string;
  if ((state === 'suspended' || state === 'interrupted') && resumingContext !== ctx) {
    // An interrupted current phrase's clock must run again before onended can
    // hand over to the fresh context. Never stop/replay it to repair the route.
    resumingContext = ctx;
    void ctx.resume().then(() => { if (audioCtx === ctx) pump(); }, () => {}).finally(() => {
      if (resumingContext === ctx) resumingContext = null;
    });
  }
  return audioCtx;
}

/**
 * The mic or platform has changed the audio route: make playback on a fresh context.
 *
 * A context that was already running when the mic took the
 * route keeps the output it had, and on a Mac app (WebKit) with Bluetooth that output is gone: every reply was
 * decoded, scheduled and "played", and nothing was heard. Play on a stopped reply after a reload (before voice was
 * on) is exactly how the page ends up with one. The decoded buffers belong to no context, so a context nothing is
 * sounding on is closed and a fresh one takes over; the per-conversation output gains are rebuilt on it (a mute
 * the person set is applied as each is made). While something is sounding it is left alone, and the swap happens
 * the moment it ends (the scheduler's next pass, between two phrases).
 */
export function renewAudioContext(): AudioContext | null {
  contextNeedsRenewal = audioCtx !== null;
  swapStaleContext();
  return ensureAudioContext();
}

/** A route change is pending until the current phrase finishes. */
let contextNeedsRenewal = false;

function swapStaleContext(): void {
  const old = audioCtx;
  if (!contextNeedsRenewal || !old || currentSource !== null) return;
  contextNeedsRenewal = false;
  // close() emits statechange too; the retired graph must not renew its successor.
  playbackLifecycleOff?.();
  playbackLifecycleOff = null;
  for (const gain of outputGains.values()) {
    try { gain.disconnect(); } catch { /* already gone */ }
  }
  outputGains.clear();
  audioCtx = null;
  void old.close().catch(() => {});
  ensureAudioContext();
}

/** Can this document make sound right now?
 *
 *  Browser autoplay policy is a real constraint, not an implementation detail:
 *  a page that reloads mid-reply may reconstruct playback TRUTH from durable
 *  facts, but it may not become audible again without a gesture. The scheduler
 *  therefore leaves recovered items `ready` and visible rather than pretending
 *  to play them. */
export function canPlayAudibly(): boolean {
  return audioCtx !== null && audioCtx.state === 'running';
}

// ── ledger ──────────────────────────────────────────────────────────────────

function itemsFor(conversationKey: string): SpeechItem[] {
  const out: SpeechItem[] = [];
  for (const item of items.values()) {
    if (item.conversationKey === conversationKey) out.push(item);
  }
  return out.sort((a, b) => a.order - b.order);
}

/** Every item still in the queue, in the authority's order — whether or not
 *  anything will ever play it. This is the raw ledger read; the OBLIGATION
 *  read is {@link owedHearingFor}. */
function pendingFor(conversationKey: string): SpeechItem[] {
  return itemsFor(conversationKey).filter(
    (item) => item.state === 'queued' || item.state === 'fetching' || item.state === 'ready',
  );
}

/**
 * Items still OWED A HEARING: pending AND playable by the scheduler.
 *
 * One queue, one eligibility gate, shared by every predicate that counts it.
 * `nextReadyFor` steps over items `autoplayEligible` refuses — recovered
 * history nobody granted — so a drain, busy, or queue-chip read that counted
 * them was claiming an obligation nothing would ever discharge: those items
 * sit `ready` forever, never played, never terminal. That is the third
 * outcome ADR-0127 §11 forbids, and it is what kept Stop audio (and the
 * queued-audio chip, and `isVoicing`) alive after speech had ended on any
 * conversation with recovered history. The history itself is untouched by
 * this distinction: it stays in the ledger, `ready`, replayable — merely not
 * OWED.
 *
 * It answers "will the scheduler still play something here", which is the
 * queue chip's and `isVoicing`'s question. It is NOT the Stop control's — that
 * one asks {@link stoppablePlaybackFor}, because a segment sounding right now
 * is stoppable and is no longer owed anything, and a segment merely queued
 * before its bytes decode is owed a hearing but is not yet a thing to stop.
 * Same eligibility gate, two genuinely different questions.
 */
function owedHearingFor(conversationKey: string): SpeechItem[] {
  return pendingFor(conversationKey).filter(autoplayEligible);
}

/**
 * May this segment claim the floor on its own?
 *
 * LIVE speech may: it exists because a turn just spoke, and the person is
 * waiting for it. RECOVERED speech may not — it is history, and a page load is
 * not a request to hear the conversation again. History becomes eligible only
 * when a person names it (`replay`), which is the one gesture that means "play
 * this."
 *
 * Storing `source` and never reading it is what let a refresh re-speak an entire
 * conversation from sequence 1.
 */
function autoplayEligible(item: SpeechItem): boolean {
  return item.source === 'live' || grantedItems.has(item.key);
}

/**
 * Did a person already end THIS turn's speech, and with which word?
 *
 * Asked at admission, answered entirely from the ledger. Stop names the
 * segments that exist at that instant and leaves `stopped` plus its reason on
 * each of them; a segment of the same canonical turn arriving afterwards is
 * part of the very output the person ended, and its stopped siblings say so.
 *
 * THIS IS NOT A WATERMARK. The banned `stoppedGeneration` map mirrored the
 * engine's SOCKET-scoped generation under a CONVERSATION key, so a stop at
 * generation 3 silenced the next socket's generations 1–3 forever with no path
 * to clear it. This is scoped to one engine-minted `turn_id`: a later turn is a
 * different id and is untouched by construction, and the fact lives exactly as
 * long as the segments it is derived from. It stores nothing.
 *
 * Only a DECISION binds. `unfocused` is the operator looking elsewhere and
 * `teardown`/`replaced` are the surface's own bookkeeping — none of them is
 * someone declining a reply, and a returning operator must not find the rest of
 * the turn pre-silenced. `skip` names one segment, never the turn.
 */
function decidedStopFor(conversationKey: string, turnId?: string): PlaybackEndReason | null {
  if (!turnId) return null;
  for (const item of itemsFor(conversationKey)) {
    if (item.identity.turnId !== turnId) continue;
    if (item.state !== 'stopped') continue;
    if (item.endReason === 'operator' || item.endReason === 'barge') return item.endReason;
  }
  return null;
}

function nextReadyFor(conversationKey: string): SpeechItem | null {
  // Fire (modification 4): a paused phrase holds its own turn (the rest of its reply and the turn's later
  // replies); a later turn's speech still plays.
  const owned = itemsFor(conversationKey);
  const turnOf = (item: SpeechItem) => item.identity.turnId ?? speechMessageKey(item.identity) ?? item.key;
  const held = new Set(owned.filter((item) => item.state === 'paused').map(turnOf));
  for (const item of owned) {
    if (held.has(turnOf(item))) continue;
    // History is stepped over, never waited on. A recovered segment that nobody
    // asked for must not be able to delay — or block — a live reply.
    if (!autoplayEligible(item)) continue;
    if (item.state === 'ready') return item;
    // An eligible `queued`/`fetching` item ahead of a ready one HOLDS THE LINE:
    // playing past it would reorder a conversation's own speech, which no policy
    // is allowed to do. It is bounded by `FETCH_DEADLINE_MS` so the line can
    // never be held forever.
    if (item.state === 'queued' || item.state === 'fetching') return null;
  }
  return null;
}

function evictIfNeeded(conversationKey: string): void {
  const owned = itemsFor(conversationKey);
  if (owned.length <= MAX_ITEMS_PER_CONVERSATION) return;
  const evictable = owned.filter(
    (item) =>
      item.state === 'completed' || item.state === 'stopped' || item.state === 'skipped' ||
      item.state === 'failed',
  );
  const overflow = owned.length - MAX_ITEMS_PER_CONVERSATION;
  // Fire (modification 1): a named item is never removed; only an unnamed one leaves the ledger.
  for (const item of evictable.filter((entry) => !entry.identity.speechId).slice(0, overflow)) {
    items.delete(item.key);
    // Stated, because a cap that trims history quietly reads as "we kept
    // everything" to every reader downstream.
    console.info('[voice] speech ledger evicted', {
      conversationKey,
      key: item.key,
      state: item.state,
    });
  }
  // The bound now holds the decoded audio: past it, the oldest finished named items give theirs up.
  let holding = itemsFor(conversationKey).filter((entry) => entry.buffer !== null).length;
  for (const item of evictable) {
    if (holding <= MAX_ITEMS_PER_CONVERSATION) break;
    if (!item.identity.speechId || item.buffer === null || !items.has(item.key)) continue;
    item.buffer = null;
    holding -= 1;
    console.info('[voice] speech ledger released audio', {
      conversationKey,
      key: item.key,
      state: item.state,
    });
  }
}

export function itemsForConversation(conversationKey: string): readonly Readonly<SpeechItem>[] {
  return itemsFor(conversationKey);
}

export function itemFor(key: string): Readonly<SpeechItem> | undefined {
  return items.get(key);
}

export function hasAdmitted(conversationKey: string, identity: SpeechIdentity): boolean {
  if (typeof identity.sequence === 'number' && Number.isFinite(identity.sequence)) {
    return items.has(`${conversationKey}#seq:${identity.sequence}`);
  }
  if (identity.speechId) return items.has(`${conversationKey}#id:${identity.speechId}`);
  return false;
}

// ── admission ───────────────────────────────────────────────────────────────

export type AdmitSpeech = {
  conversationKey: string;
  identity?: SpeechIdentity;
  /** Base64 audio, when the bytes are already in hand (the live path). */
  audio?: string;
  source?: SpeechSource;
  terminal?: boolean;
  voicingId?: string;
};

/**
 * Admit one speech segment. Idempotent by {@link speechKey}: re-admitting a
 * segment already in the ledger returns that one item and enriches only durable
 * identity fields the earlier transport did not know. It never creates a copy.
 */
export async function admitSpeech(request: AdmitSpeech): Promise<Readonly<SpeechItem> | null> {
  const identity = request.identity ?? {};
  const key = speechKey(request.conversationKey, identity);
  const existing = items.get(key);
  if (existing) {
    // Live transport can race ahead of a richer durable manifest. Dedupe keeps
    // one item, but it must not throw away authority fields learned later — in
    // particular `turnId`, which binds message controls to speech already heard.
    let enriched = false;
    for (const field of ['sequence', 'speechId', 'turnId', 'messageId', 'generation'] as const) {
      if (existing.identity[field] === undefined && identity[field] !== undefined) {
        existing.identity[field] = identity[field] as never;
        enriched = true;
      }
    }
    if (enriched) notifyItem(existing);
    // The race also runs the OTHER way: the engine commits a segment durably
    // BEFORE it transmits the bytes, so a recovery pass overlapping an
    // in-flight reply admits the segment first — byte-less, `ready`,
    // ineligible. The live frame that then arrives carries the only bytes
    // this item will ever be handed; discarding it as a duplicate silenced
    // the segment (it sat offering "Play" for speech the person was owed
    // NOW). Bytes are accepted into the item the dedupe kept, and a live
    // arrival makes it what it would have been had the wire won the race —
    // live, and so owed a hearing. A state a command already named (stopped,
    // skipped) is a decision, not a race, and stands.
    if (
      request.audio &&
      !existing.buffer &&
      (existing.state === 'queued' || existing.state === 'fetching' || existing.state === 'ready')
    ) {
      if ((request.source ?? 'live') === 'live') existing.source = 'live';
      if (request.terminal) existing.terminal = true;
      await decodeInto(existing, base64ToBytes(request.audio));
    }
    return existing;
  }

  const order =
    typeof identity.sequence === 'number' && Number.isFinite(identity.sequence)
      ? identity.sequence
      : ++arrivalOrdinal;
  const item: SpeechItem = {
    key,
    conversationKey: request.conversationKey,
    identity,
    source: request.source ?? 'live',
    voicingId: request.voicingId,
    terminal: request.terminal ?? false,
    order,
    state: 'queued',
    buffer: null,
  };
  items.set(key, item);
  admissions.set(request.conversationKey, admissionCount(request.conversationKey) + 1);

  /**
   * ADMIT FIRST, THEN OBEY THE COMMAND ALREADY GIVEN.
   *
   * The door used to hold its own `Set<sessionScope>` and RETURN from the audio
   * sink — the segment never reached the ledger at all, so it could not be
   * replayed, could not appear in this message's controls, and left the heard
   * record quietly disagreeing with the durable record the engine had already
   * committed (ADR-0127 §5/§6). A dropped segment is not `stopped`; it is
   * missing.
   *
   * So the rest of a stopped turn is admitted, keeps its bytes, and lands in
   * the state the person's command already named. Set BEFORE decode, because
   * `decodeInto` advances only queued/fetching/ready items — so the bytes fill
   * the buffer for a later Replay while the state, the reason, and the retired
   * Stop control all stand.
   */
  const decided = decidedStopFor(request.conversationKey, identity.turnId);
  if (decided) {
    item.state = 'stopped';
    item.endReason = decided;
  }

  notifyItem(item);
  notifyQueue(request.conversationKey);
  evictIfNeeded(request.conversationKey);
  // NOTE: the output turn is exposed only once bytes actually decode (see
  // `decodeInto`). Announcing a stoppable turn at admission would manufacture a
  // Stop control for audio that turns out to be undecodable — a button that
  // stops nothing.

  if (request.audio) {
    await decodeInto(item, base64ToBytes(request.audio));
  } else if (decided) {
    // Nothing to fetch: a stopped segment costs no byte read until someone
    // presses Replay, exactly as recovered history does.
  } else if (item.source === 'recovered') {
    // A RECOVERED segment is not fetched at admission. It is history: nobody
    // asked to hear it, so nothing spends a byte read on it until someone does
    // (`replay`). Fetching every historic segment eagerly is what made a page
    // load issue dozens of concurrent reads and queue the new live reply behind
    // them.
    transition(item, 'ready');
  } else {
    // Bytes live in the durable authority; fetch them on the scheduler's terms.
    transition(item, 'fetching');
    void fetchInto(item);
  }
  pump();
  return item;
}

function base64ToBytes(base64: string): ArrayBuffer {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

async function decodeInto(item: SpeechItem, bytes: ArrayBuffer): Promise<void> {
  // Use the context we already have; only try to CREATE one if none exists.
  // Decode must never be the thing that constructs an AudioContext — that is a
  // user-gesture concern, and asking for one here off the gesture path is what
  // turned a perfectly good segment into a `failed` item.
  const ctx = audioCtx ?? ensureAudioContext();
  if (!ctx) {
    fail(item, 'no audio context');
    return;
  }
  try {
    item.buffer = await ctx.decodeAudioData(bytes.slice(0));
  } catch (error) {
    fail(item, 'undecodable audio', `${describeError(error)}; ${bytes.byteLength} bytes`);
    return;
  }
  failedAttempts.delete(item.key);
  if (
    item.identity.speechId && !replayKept.has(item.key) &&
    (item.state === 'skipped' || item.state === 'stopped' || item.state === 'completed' || item.state === 'failed')
  ) {
    item.buffer = null; // decoded after the phrase was left behind: no copy is kept
    return;
  }
  // A command may have landed while decode yielded. It named a STATE, and the
  // state wins: a stopped item stays stopped (and replayable) rather than
  // silently jumping the queue — and it must not resurrect a Stop control the
  // command just retired. `ready` is included for the byte-upgrade path: an
  // item recovery admitted byte-less is already `ready`, and bytes decoding
  // for it now expose the same stoppable output turn a wire-first admission
  // would have.
  if (item.state === 'queued' || item.state === 'fetching' || item.state === 'ready') {
    transition(item, 'ready');
  }
  pump();
}

async function fetchInto(item: SpeechItem): Promise<void> {
  const fetcher = speechFetcher;
  if (!fetcher) {
    fail(item, 'no speech fetcher bound');
    return;
  }
  // A BYTE READ MAY NOT HOLD THE LINE FOREVER. A browser `fetch` has no default
  // timeout, so a hung connection leaves the item in `fetching` — and an
  // eligible `fetching` item blocks every later reply on that conversation.
  // Unbounded waiting is not backpressure; it is silence with no disposition.
  // The deadline turns it into a VISIBLE failure, which the queue can step past.
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<'timeout'>((resolve) => {
    timer = setTimeout(() => resolve('timeout'), FETCH_DEADLINE_MS);
  });
  abortFetch(item);
  const controller = new AbortController();
  item.fetchAbort = controller;
  const current = () => item.fetchAbort === controller; // false once the read was called off
  try {
    const outcome = await Promise.race([fetcher(item, controller.signal), deadline]);
    if (!current()) return;
    if (outcome === 'timeout') {
      controller.abort();
      fail(item, 'speech fetch timed out');
      return;
    }
    if (!outcome) {
      fail(item, 'speech unavailable');
      return;
    }
    item.fetchAbort = undefined;
    await decodeInto(item, outcome);
  } catch (error) {
    if (current()) fail(item, 'speech fetch failed', describeError(error)); // a read called off on purpose is not a failure
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function describeError(error: unknown): string {
  if (error instanceof Error) return `${error.name}: ${error.message}`;
  return String(error);
}

function fail(item: SpeechItem, reason: string, detail?: string): void {
  // Modification 9: never silent, and a phrase someone asked to hear gets one more try before it ends anything.
  const attempt = (failedAttempts.get(item.key) ?? 0) + 1;
  const retrying = attempt === 1 && grantedItems.has(item.key) && Boolean(item.identity.speechId) && speechFetcher !== null
    && (item.state === 'fetching' || item.state === 'queued');
  const report: SpeechFailureReport = { reason, ...(detail ? { detail } : {}), attempt, retrying };
  console.warn('[voice] speech failed', { key: item.key, speechId: item.identity.speechId, ...report });
  try {
    failureReporter?.(item, report);
  } catch {
    // the report is evidence, never a second failure
  }
  if (retrying) {
    failedAttempts.set(item.key, attempt);
    if (item.state !== 'fetching') transition(item, 'fetching');
    void fetchInto(item);
    return;
  }
  failedAttempts.delete(item.key);
  item.failure = reason;
  transition(item, 'failed');
  // Fire: a phrase someone asked to hear that can't be had ends that message's replay. Stepping past it
  // started Replay in the middle of the message (a render that failed, or waited past the deadline behind others).
  if (grantedItems.has(item.key)) {
    const message = speechMessageKey(item.identity);
    const later = itemsFor(item.conversationKey).filter((entry) =>
      entry.order > item.order && speechMessageKey(entry.identity) === message && grantedItems.has(entry.key)
      && (entry.state === 'queued' || entry.state === 'fetching' || entry.state === 'ready'));
    // Modification 9: none of them is wanted any more, so skipping one doesn't start the read of the next.
    for (const entry of later) wantedAudio.delete(entry.key);
    for (const entry of later) transition(entry, 'skipped', 'skip');
  }
  pump();
}

// ── the scheduler ───────────────────────────────────────────────────────────

function releaseFloor(): void {
  if (floorHolder === null) return;
  const previous = floorHolder;
  floorHolder = null;
  notifyReading(previous, null);
  notifyFloor(null);
}

function claimant(): string | null {
  // An explicit grant (the door's selection act) outranks ambient focus, and is
  // consumed once so it can never pin the floor. It does NOT outrank a named
  // focus: a grant for a conversation the operator has since left is stale by
  // definition, and a grant that never got consumed used to wait indefinitely
  // for a chance to speak into a conversation nobody was reading.
  for (const key of explicitGrants) {
    if (focusedKey !== null && key !== focusedKey) continue;
    if (nextReadyFor(key)) return key;
  }
  const conversations = new Set<string>();
  for (const item of items.values()) conversations.add(item.conversationKey);
  for (const key of conversations) {
    if (focusResolver(key) && nextReadyFor(key)) return key;
  }
  return null;
}

/**
 * THE scheduler. Runs after every state change; idempotent and side-effect-free
 * when there is nothing to do.
 */
export function pump(): void {
  swapStaleContext(); // a pending route renewal belongs between phrases
  const ctx = audioCtx;
  if (!ctx) return;

  // THE EXCLUSIVE-AUDIBILITY RULE, and it runs BEFORE the sounding gate below —
  // which is the whole reason it had no effect when it was expressed only as an
  // admission-time question. `pump` returns the moment a source is playing, so
  // every focus change that arrived mid-utterance found the scheduler already
  // gone. The floor may only ever be held by the conversation in view.
  //
  // It ends the SOUND. `retireAudibility` keeps every segment, so the reply is
  // still there to be played on purpose, and the conversation behind it never
  // stops reasoning, producing or committing its speech.
  if (focusedKey !== null && floorHolder !== null && floorHolder !== focusedKey) {
    retireAudibility(floorHolder);
    return;
  }

  if (currentSource) return;
  if (!canPlayAudibly()) return;

  if (floorHolder !== null) {
    const next = nextReadyFor(floorHolder);
    if (next) {
      start(next);
      return;
    }
    // The holder has nothing ready. Freeing the floor is an EVENT: the release
    // below re-enters this function, so a conversation waiting behind it plays
    // immediately instead of waiting for the operator to re-select it.
    releaseFloor();
  }

  const next = claimant();
  if (floorWait && floorWait.key !== next) endFloorWait();
  if (!next || mustWaitForFloor(next)) return;
  explicitGrants.delete(next);
  floorHolder = next;
  notifyFloor(next);
  const item = nextReadyFor(next);
  if (item) start(item);
}

/** Modification 10: a phrase someone asked to hear waits until the user is not speaking. True while it waits. */
function mustWaitForFloor(conversationKey: string): boolean {
  const item = nextReadyFor(conversationKey);
  const asked = !!item && (grantedItems.has(item.key) || playbackOffsets.has(item.key));
  if (!item || !asked || !floorAsker || freeFloor === conversationKey) {
    endFloorWait();
    return false;
  }
  const messageKey = speechMessageKey(item.identity) ?? item.key;
  if (floorWait) {
    // Already asked for this chat; another message may be the one waiting now.
    if (floorWait.itemKey !== item.key) {
      floorWait.itemKey = item.key;
      floorWait.messageKey = messageKey;
      notifyItem(item);
    }
    return true;
  }
  const wait = { key: conversationKey, messageKey, itemKey: item.key, abort: new AbortController() };
  floorWait = wait;
  notifyItem(item);
  void floorAsker(conversationKey, wait.abort.signal)
    .catch(() => {}) // the engine can't say: the phrase plays
    .then(() => {
      if (floorWait !== wait) return;
      freeFloor = conversationKey;
      try {
        pump();
      } finally {
        freeFloor = null; // the answer is about now; a claim that could not happen asks again
      }
      if (floorWait === wait) endFloorWait();
    });
  return true;
}

function endFloorWait(): void {
  const wait = floorWait;
  if (!wait) return;
  floorWait = null;
  wait.abort.abort();
  const item = items.get(wait.itemKey);
  if (item) notifyItem(item);
}

/** Modification 10: the message that waits for the user to finish, if one does. */
export function waitingMessage(conversationKey: string): string | null {
  return floorWait?.key === conversationKey ? floorWait.messageKey : null;
}

function start(item: SpeechItem): void {
  const ctx = audioCtx;
  if (!ctx || !item.buffer) return;
  const source = ctx.createBufferSource();
  source.buffer = item.buffer;
  const edge = ctx.createGain();
  const startAt = ctx.currentTime;
  edge.gain.value = 0;
  edge.gain.setTargetAtTime(1, startAt, EDGE_TIME_CONSTANT_S);
  source.connect(edge);
  edge.connect(gainFor(ctx, item.conversationKey));
  currentSource = source;
  currentEdge = edge;
  currentKey = item.key;
  noteStart(item);
  const offset = playbackOffsets.get(item.key) ?? 0;
  currentStartedAt = ctx.currentTime;
  stoppingCurrent = false;
  transition(item, 'playing');
  notifyReading(item.conversationKey, item.voicingId ?? null);
  source.onended = () => {
    edge.disconnect();
    if (currentSource !== source) return;
    currentSource = null;
    currentEdge = null;
    currentKey = null;
    const deliberate = stoppingCurrent;
    stoppingCurrent = false;
    if (!deliberate && item.state === 'playing') transition(item, 'completed');
    if (!deliberate) playbackOffsets.delete(item.key);
    pump();
  };
  source.start(startAt, offset);
  if (ctx.state === "running") connectionMeasurements.playbackStarted(item.conversationKey);
}

function stopCurrentNode(): void {
  if (!currentSource) return;
  stoppingCurrent = true;
  const ctx = audioCtx;
  try {
    if (ctx && currentEdge) {
      // Down to silence (under 1% in five time constants), then stop: no step at the cut.
      const now = ctx.currentTime;
      currentEdge.gain.cancelScheduledValues(now);
      currentEdge.gain.setTargetAtTime(0, now, EDGE_TIME_CONSTANT_S);
      currentSource.stop(now + 5 * EDGE_TIME_CONSTANT_S);
    } else {
      currentSource.stop();
    }
  } catch {
    // already stopped
  }
  currentSource = null;
  currentEdge = null;
  currentKey = null;
}

// ── commands ────────────────────────────────────────────────────────────────

/**
 * Stop this conversation's playback.
 *
 * Ends the SOUND and nothing else. Every affected item stays in the ledger in
 * `stopped`, so it is replayable, and the durable artifact behind it is
 * untouched. Because Stop destroys nothing and sets no latch, a later turn
 * arrives as a new item and cannot be poisoned by it — the sticky-suppression
 * loss mode is unreachable by construction rather than bounded by a timer.
 */
export function stopPlayback(conversationKey: string, reason: PlaybackEndReason = 'operator'): void {
  pendingReplays.delete(conversationKey); // modification 7: a Replay still asking the engine never starts
  if (floorHolder === conversationKey) stopCurrentNode();
  // Stop names the segments that EXIST right now, and nothing else. It records
  // no watermark, sets no latch and leaves no residue, so a reply that has not
  // been admitted yet cannot be reached by it — whatever socket, generation or
  // lifetime that reply eventually arrives on.
  for (const item of itemsFor(conversationKey)) {
    if (
      item.state === 'playing' ||
      item.state === 'paused' ||
      item.state === 'ready' ||
      item.state === 'queued' ||
      item.state === 'fetching'
    ) {
      transition(item, 'stopped', reason);
    }
  }
  for (const item of itemsFor(conversationKey)) grantedItems.delete(item.key);
  if (duckedEndpoints.delete(conversationKey)) applyGain(conversationKey);
  if (floorHolder === conversationKey) releaseFloor();
  // The person ended this output turn, so the Stop control retires NOW —
  // there is nothing left for it to stop. It is not a claim that the speech is
  // gone: `replay` re-opens the turn when a retained segment is played again.
  // Nothing to retire by hand: the loop above terminalized every affected
  // segment, and the control is a reading of exactly those states.
  refreshStoppablePlayback(conversationKey);
  pump();
}

/**
 * The operator is no longer looking at this conversation.
 *
 * Deliberately NOT a third stop authority: it is the one Stop command with the
 * one reason that says why, plus the removal of the standing grant that would
 * otherwise let the conversation take the floor back without being looked at.
 * Everything it silences stays in the ledger and stays replayable.
 */
let retiringAudibility = false;
function retireAudibility(conversationKey: string): void {
  // One retirement is ONE act. Stopping a node fires its `onended`, which
  // re-enters the scheduler while the floor is still held and the source is
  // still set — and the rule above would then start the same retirement again,
  // from inside itself. Acting on the node and on the item in one tick without
  // saying so is the same hazard `stoppingCurrent` exists for, one level up.
  if (retiringAudibility) return;
  retiringAudibility = true;
  try {
    explicitGrants.delete(conversationKey);
    stopPlayback(conversationKey, 'unfocused');
  } finally {
    retiringAudibility = false;
  }
}

/**
 * The operator spoke over this conversation.
 *
 * Modelled explicitly and recorded distinctly, but it is NOT a second stop
 * authority: it is this one command with its own reason. Barge and Stop were
 * indistinguishable on the wire for months, which is why nobody could tell a
 * misfiring detector from a person pressing a button.
 */
export function bargePlayback(conversationKey: string): void {
  stopPlayback(conversationKey, 'barge');
}

export function skipCurrent(conversationKey: string): void {
  if (floorHolder !== conversationKey || !currentKey) return;
  const item = items.get(currentKey);
  stopCurrentNode();
  if (item) {
    playbackOffsets.delete(item.key);
    transition(item, 'skipped', 'skip');
  }
  pump();
}

/** Skip the audible message, not merely one R7 phrase within it. */
export function skipTurn(conversationKey: string, turnId: string): boolean {
  const turnItems = itemsFor(conversationKey).filter(
    (item) => item.identity.turnId === turnId,
  );
  if (turnItems.length === 0) return false;

  const current = currentKey ? items.get(currentKey) : undefined;
  if (current?.conversationKey === conversationKey && current.identity.turnId === turnId) {
    stopCurrentNode();
  }
  for (const item of turnItems) {
    grantedItems.delete(item.key);
    playbackOffsets.delete(item.key);
    if (
      item.state === 'playing' ||
      item.state === 'paused' ||
      item.state === 'ready' ||
      item.state === 'queued' ||
      item.state === 'fetching'
    ) {
      transition(item, 'skipped', 'skip');
    }
  }
  pump();
  return true;
}

export function pausePlayback(conversationKey: string): void {
  if (floorWait?.key === conversationKey) {
    // Modification 10: Pause during the wait holds the phrase that was about to sound.
    const waiting = items.get(floorWait.itemKey);
    endFloorWait();
    if (waiting?.state === 'ready') {
      transition(waiting, 'paused');
      notePlayback(waiting, 'paused');
    }
    pump();
    return;
  }
  if (floorHolder !== conversationKey || !currentKey) return;
  const item = items.get(currentKey);
  const ctx = audioCtx;
  if (item && ctx) {
    const previousOffset = playbackOffsets.get(item.key) ?? 0;
    const elapsed = Math.max(0, ctx.currentTime - currentStartedAt);
    const duration = item.buffer?.duration;
    const nextOffset = previousOffset + elapsed;
    playbackOffsets.set(
      item.key,
      typeof duration === 'number' && Number.isFinite(duration)
        ? Math.min(nextOffset, duration)
        : nextOffset,
    );
  }
  stopCurrentNode();
  if (item) transition(item, 'paused');
  pump();
  if (item) notePlayback(item, 'paused');
}

export function resumePlayback(conversationKey: string): void {
  const paused = itemsFor(conversationKey).filter((item) => item.state === 'paused');
  for (const item of paused) transition(item, item.buffer ? 'ready' : 'queued');
  askedToHear(conversationKey);
  pump();
  if (paused[0]) notePlayback(paused[0], 'resumed');
}

/**
 * Play ONE already-admitted segment again. The Play/Replay affordance.
 *
 * Naming a segment is the gesture that makes it eligible: it is the only way
 * history ever reaches the floor, and it grants THAT key rather than the
 * conversation, so pressing Play on the fifth message does not start at the
 * first. It is also the moment a recovered segment's bytes are fetched — until
 * someone asks, history costs no byte read.
 */
export function replayTurn(conversationKey: string, turnId: string): boolean {
  const turnItems = itemsFor(conversationKey).filter(
    (item) => item.identity.turnId === turnId,
  );
  if (turnItems.length === 0) return false;

  // One message may own several R7 speech segments. Grant every segment before
  // pumping so the one scheduler replays the whole message in durable order,
  // never only the phrase a component happened to see first.
  for (const item of turnItems) {
    playbackOffsets.delete(item.key);
    grantedItems.add(item.key);
    if (item.buffer) transition(item, 'ready');
    else if (item.state !== 'fetching') requestAudio(item);
  }
  refreshStoppablePlayback(conversationKey);
  askedToHear(conversationKey);
  pump();
  return true;
}

export function replay(key: string): boolean {
  const item = items.get(key);
  if (!item) return false;
  grantedItems.add(key);
  if (item.state === 'playing') return true;
  // A replay makes this segment stoppable again — the person can stop what
  // they just chose to hear. Stated by the states below, not by a flag.
  refreshStoppablePlayback(item.conversationKey);
  if (item.buffer) transition(item, 'ready');
  else if (item.state !== 'fetching') requestAudio(item);
  askedToHear(item.conversationKey);
  pump();
  return true;
}

// ── one message (Fire, modification 3) ────────────────────────────────

/** The message a phrase is played and skipped with: its own when the engine named it, else its turn (Fire's). */
export function speechMessageKey(identity: SpeechIdentity): string | undefined {
  return identity.messageId ?? identity.turnId;
}

/**
 * Play one assistant message's phrases again, in order, and nothing of the rest of its turn.
 *
 * Modification 7: the whole message, as the engine has it, rendered fresh. The engine is asked for the message's
 * phrases first, so a phrase the page never held plays too; without a lister (or when the engine cannot say) the
 * phrases the page holds play.
 */
export function replayMessage(conversationKey: string, messageKey: string): boolean {
  const known = itemsFor(conversationKey).filter((item) => speechMessageKey(item.identity) === messageKey);
  if (known.length === 0) return false;
  const lister = speechLister;
  if (!lister) return playMessageAgain(conversationKey, messageKey);
  const press = Symbol('replay');
  pendingReplays.set(conversationKey, press);
  void lister(known[0]!)
    .then(async (listed) => {
      for (const identity of listed ?? []) {
        if (speechMessageKey(identity) !== messageKey) continue;
        // Held or not: admission is idempotent, and a phrase held without its message (known only by its turn)
        // is named here, so it plays with the message it is from (modification 9).
        await admitSpeech({ conversationKey, identity, source: 'recovered', terminal: true });
      }
    })
    .catch(() => {}) // the engine could not list: play what the page holds
    .finally(() => {
      if (pendingReplays.get(conversationKey) !== press) return;
      pendingReplays.delete(conversationKey);
      playMessageAgain(conversationKey, messageKey);
    });
  return true;
}

function playMessageAgain(conversationKey: string, messageKey: string): boolean {
  const messageItems = itemsFor(conversationKey).filter(
    (item) => speechMessageKey(item.identity) === messageKey,
  );
  if (messageItems.length === 0) return false;
  endPausedReplies(conversationKey, messageKey); // modification 4: Play on another reply ends a paused one
  for (const item of messageItems) {
    // Modification 6: a new press renders everything again; nothing the last press rendered is played.
    if (replayKept.delete(item.key)) item.buffer = null;
    if (item.state === 'fetching') transition(item, 'queued');
    playbackOffsets.delete(item.key);
    grantedItems.add(item.key);
    if (item.buffer) transition(item, 'ready');
    else if (item.state !== 'fetching') requestAudio(item);
  }
  refreshStoppablePlayback(conversationKey);
  askedToHear(conversationKey);
  pump();
  return true;
}

/** Skip one assistant message's phrases (the audible one, and the rest of that message). */
export function skipMessage(conversationKey: string, messageKey: string): boolean {
  const messageItems = itemsFor(conversationKey).filter(
    (item) => speechMessageKey(item.identity) === messageKey,
  );
  if (messageItems.length === 0) return false;
  pendingReplays.delete(conversationKey); // modification 7
  const current = currentKey ? items.get(currentKey) : undefined;
  if (current?.conversationKey === conversationKey && speechMessageKey(current.identity) === messageKey) {
    stopCurrentNode();
  }
  for (const item of messageItems) {
    grantedItems.delete(item.key);
    playbackOffsets.delete(item.key);
    if (
      item.state === 'playing' ||
      item.state === 'paused' ||
      item.state === 'ready' ||
      item.state === 'queued' ||
      item.state === 'fetching'
    ) {
      transition(item, 'skipped', 'skip');
    }
  }
  pump();
  return true;
}

/**
 * A turn settled: the page folds its commentary into "Worked for…", so only the answer is still
 * spoken. The commentary's phrases not sounding yet are skipped; the one sounding finishes. They keep their Play.
 */
export function settleTurn(conversationKey: string, turnId: string, answerKey: string): void {
  for (const item of itemsFor(conversationKey)) {
    if (item.identity.turnId !== turnId || speechMessageKey(item.identity) === answerKey) continue;
    if (grantedItems.has(item.key)) continue; // one he pressed Play on
    if (item.state === 'ready' || item.state === 'queued' || item.state === 'fetching') transition(item, 'skipped', 'skip');
  }
  pump();
}

/** Modification 4: the message's phrases, in order (the playback line draws one segment for each). */
export function messagePhrases(conversationKey: string, messageKey: string): readonly Readonly<SpeechItem>[] {
  return itemsFor(conversationKey).filter((item) => speechMessageKey(item.identity) === messageKey);
}

/** Modification 4: how far through its clip the conversation's sounding (or paused) phrase is, 0 to 1. */
export function soundingProgress(conversationKey: string): { key: string; fraction: number } | null {
  const ctx = audioCtx;
  const playing = currentKey ? items.get(currentKey) : undefined;
  const item = playing?.conversationKey === conversationKey
    ? playing
    : itemsFor(conversationKey).find((entry) => entry.state === 'paused');
  const duration = item?.buffer?.duration;
  if (!item || !duration || !Number.isFinite(duration)) return null;
  const elapsed = item === playing && ctx ? Math.max(0, ctx.currentTime - currentStartedAt) : 0;
  return { key: item.key, fraction: Math.min(1, ((playbackOffsets.get(item.key) ?? 0) + elapsed) / duration) };
}

/** Modification 4: Play on one reply ends a paused other one, all of it (it offers Replay). */
function endPausedReplies(conversationKey: string, messageKey: string): void {
  const paused = new Set(
    itemsFor(conversationKey)
      .filter((item) => item.state === 'paused' && speechMessageKey(item.identity) !== messageKey)
      .map((item) => speechMessageKey(item.identity) ?? item.key),
  );
  if (paused.size === 0) return;
  for (const item of itemsFor(conversationKey)) {
    if (!paused.has(speechMessageKey(item.identity) ?? item.key)) continue;
    if (item.state === 'paused' || item.state === 'ready' || item.state === 'queued' || item.state === 'fetching') {
      playbackOffsets.delete(item.key);
      transition(item, 'stopped', 'operator');
    }
  }
}

/**
 * Modification 4: play a message from the start of its phrase `index` (the playback line). The
 * phrases before it are passed over, those from it on play in order. `play: false` on a paused message moves it and
 * leaves it paused. Past its last phrase, the message ends.
 */
export function seekMessage(conversationKey: string, messageKey: string, index: number, play = true): boolean {
  const messageItems = itemsFor(conversationKey).filter(
    (item) => speechMessageKey(item.identity) === messageKey,
  );
  if (messageItems.length === 0) return false;
  pendingReplays.delete(conversationKey); // modification 7: a jump supersedes a Replay still asking the engine
  const current = messageItems.find((item) => item.state === 'playing' || item.state === 'paused');
  const staysPaused = !play && current?.state === 'paused';
  const target = Math.max(0, index);
  if (current && currentKey === current.key) stopCurrentNode();
  if (play) endPausedReplies(conversationKey, messageKey);
  toppingUp = true; // nothing is asked for until the whole jump is settled
  messageItems.forEach((item, i) => {
    playbackOffsets.delete(item.key);
    if (i < target) {
      if (item.state !== 'completed' && item.state !== 'skipped' && item.state !== 'failed') transition(item, 'skipped', 'skip');
      return;
    }
    grantedItems.add(item.key);
    if (!item.buffer && item.state !== 'fetching') requestAudio(item);
    if (i === target && staysPaused) transition(item, 'paused');
    else if (item.buffer) transition(item, 'ready');
  });
  toppingUp = false;
  const held = messageItems[target];
  if (staysPaused && held && held.state === 'paused' && !held.buffer && !held.fetchAbort) {
    wantedAudio.delete(held.key); // a paused phrase is asked for at once, so Resume has it
    requestedAudio.add(held.key);
    replayKept.add(held.key);
    void fetchInto(held);
  }
  // Modification 6: reads started for a position the person has left are called off, so the phrase jumped to is asked
  // for first; the phrases after it are asked for again, one or two ahead, as they are reached.
  messageItems.forEach((item, i) => {
    if (i >= target + REPLAY_AHEAD && item.state === 'fetching' && requestedAudio.has(item.key)) {
      transition(item, 'queued');
      wantedAudio.add(item.key);
    }
  });
  topUpReplayFetches(conversationKey);
  if (!staysPaused) askedToHear(conversationKey);
  refreshStoppablePlayback(conversationKey);
  pump();
  return true;
}

/**
 * The previous or next phrase (sentence) of the message that is sounding (modification 4). Back from the first
 * phrase starts it again; on from the last ends the message. A paused message moves and stays paused.
 */
export function stepMessage(conversationKey: string, messageKey: string, direction: -1 | 1): boolean {
  const messageItems = itemsFor(conversationKey).filter(
    (item) => speechMessageKey(item.identity) === messageKey,
  );
  const index = messageItems.findIndex((item) => item.state === 'playing' || item.state === 'paused');
  if (index === -1) return false;
  return seekMessage(conversationKey, messageKey, index + direction, messageItems[index]!.state === 'playing');
}

/** A deliberate, separately-confirmed policy action — never a side effect. */
export function clearQueue(conversationKey: string): void {
  stopPlayback(conversationKey, 'teardown');
  for (const item of itemsFor(conversationKey)) items.delete(item.key);
  notifyQueue(conversationKey);
  endOutputTurn(conversationKey);
  pump();
}

/**
 * Retire every playback fact for a conversation whose owning surface ended.
 *
 * This is deliberately stronger than `clearQueue`: Stop and ordinary queue
 * clearing retain replayable history, while teardown of an ephemeral surface
 * must forget its scheduler grants, mute/duck posture, offsets, gain, reading,
 * and admission episode so a later surface reusing the key starts clean.
 */
export function releaseConversation(conversationKey: string): void {
  const itemKeys = itemsFor(conversationKey).map((item) => item.key);
  const hadReading = readingByEndpoint.has(conversationKey);
  clearQueue(conversationKey);
  for (const key of itemKeys) {
    grantedItems.delete(key);
    playbackOffsets.delete(key);
  }
  admissions.delete(conversationKey);
  explicitGrants.delete(conversationKey);
  mutedEndpoints.delete(conversationKey);
  duckedEndpoints.delete(conversationKey);
  activeOutputTurns.delete(conversationKey);
  readingByEndpoint.delete(conversationKey);
  if (hadReading) {
    for (const observer of [...readingObservers]) observer(conversationKey, null);
  }
  const gain = outputGains.get(conversationKey);
  if (gain) {
    try {
      gain.disconnect();
    } catch {
      // A disconnected Web Audio node is already retired.
    }
    outputGains.delete(conversationKey);
  }
  pump();
}

export function grantFloor(conversationKey: string): void {
  explicitGrants.add(conversationKey);
  pump();
}

export function stopAll(reason: PlaybackEndReason = 'teardown'): void {
  const conversations = new Set<string>();
  for (const item of items.values()) conversations.add(item.conversationKey);
  for (const key of conversations) stopPlayback(key, reason);
}

/**
 * The transport carrying this conversation went away.
 *
 * A NO-OP for playback, deliberately and by contract. A socket close is not a
 * command: it says nothing about whether the person wants to hear what is
 * already decoded, and the speech behind it survives in the durable authority
 * regardless. The engine's own detach path makes the same separation.
 */
export function noteTransportDetached(conversationKey: string): void {
  void conversationKey;
}

// ── output-turn bookkeeping (the door's Stop-control lifetime) ───────────────

/**
 * Terminalize this output turn.
 *
 * The door's authoritative "this turn is over" — a runtime terminal, an error,
 * a session teardown. It retires the Stop control AND terminalizes anything
 * still owed a hearing, so a decode that resolves after the terminal cannot
 * resurrect the turn and start speaking into it. That resurrection is a real
 * hazard: decoding is asynchronous, and a terminal landing mid-decode used to
 * be the difference between a clean end and a reply that spoke after its own
 * conclusion.
 *
 * Terminalized segments become `stopped` — retained and replayable, like every
 * other ended segment.
 *
 * It ends the SOUND as well as the queue. It used to terminalize only what was
 * waiting and then lower the Stop control by hand, which meant that calling it
 * mid-utterance retired the control while a source was audibly still speaking —
 * survivable while the control was a flag anyone could set, and a plain lie now
 * that the control reads the sound. "This turn is over" has to be true of the
 * segment currently making noise, or it is not authoritative at all.
 */
export function endOutputTurn(conversationKey: string): void {
  if (floorHolder === conversationKey) stopCurrentNode();
  for (const item of itemsFor(conversationKey)) {
    if (
      item.state === 'queued' ||
      item.state === 'fetching' ||
      item.state === 'ready' ||
      item.state === 'playing' ||
      item.state === 'paused'
    ) {
      transition(item, 'stopped', 'replaced');
    }
  }
  refreshStoppablePlayback(conversationKey);
}

/**
 * The SOURCE finished sending. It is no longer a gate on anything.
 *
 * It used to be the only fact that could retire the Stop control, held as a
 * one-shot token — which is the defect this file's `stoppablePlaybackFor`
 * comment describes. Retirement now follows the sound, so a terminal cannot
 * retire a reply that is still speaking (it changes no state), and its absence
 * cannot keep a silent conversation's control alive.
 *
 * Kept, and still called on every terminal, because it is a real edge at which
 * the answer may have changed and because the door's lanes bind to it.
 */
export function completeOutputTurn(conversationKey: string): void {
  refreshStoppablePlayback(conversationKey);
}

// ── gain ────────────────────────────────────────────────────────────────────

function gainFor(ctx: AudioContext, conversationKey: string): GainNode {
  let gain = outputGains.get(conversationKey);
  if (!gain) {
    gain = ctx.createGain();
    gain.gain.value = mutedEndpoints.has(conversationKey) ? 0 : 1;
    gain.connect(ctx.destination);
    outputGains.set(conversationKey, gain);
  }
  return gain;
}

function applyGain(conversationKey: string): void {
  const ctx = audioCtx;
  if (!ctx) return;
  const gain = outputGains.get(conversationKey);
  if (!gain) return;
  const target = mutedEndpoints.has(conversationKey)
    ? 0
    : duckedEndpoints.has(conversationKey)
      ? DUCK_GAIN
      : 1;
  gain.gain.cancelScheduledValues(ctx.currentTime);
  // Muted within about 5 ms, not in one step: a step mid-word is a click.
  if (target === 0) gain.gain.setTargetAtTime(0, ctx.currentTime, EDGE_TIME_CONSTANT_S);
  else gain.gain.setTargetAtTime(target, ctx.currentTime, DUCK_RAMP_S);
}

export function setEndpointOutputMuted(conversationKey: string, muted: boolean): void {
  const was = mutedEndpoints.has(conversationKey);
  if (muted) mutedEndpoints.add(conversationKey);
  else mutedEndpoints.delete(conversationKey);
  applyGain(conversationKey);
  if (was !== muted) for (const listener of [...muteListeners]) listener(conversationKey);
}

/** Fire (the speech line): a muted reply plays on silently (the volume mute: a tab out of focus; the
 *  person's mute stops rendering instead), so the line and its lit phrase ask whether anyone can hear it. A read and a
 *  change signal only; playback is untouched. */
const muteListeners = new Set<(conversationKey: string) => void>();
export function isEndpointOutputMuted(conversationKey: string): boolean {
  return mutedEndpoints.has(conversationKey);
}
export function subscribeOutputMuted(listener: (conversationKey: string) => void): () => void {
  muteListeners.add(listener);
  return () => { muteListeners.delete(listener); };
}

/** A person pressed Play, Resume or a place on the speech line: they asked to hear this conversation. Fire
 * : the door unmutes Fire's voice on it. A signal only; playback is untouched. */
const hearListeners = new Set<(conversationKey: string) => void>();
function askedToHear(conversationKey: string): void {
  explicitGrants.add(conversationKey);
  for (const listener of [...hearListeners]) listener(conversationKey);
}
export function subscribeAskedToHear(listener: (conversationKey: string) => void): () => void {
  hearListeners.add(listener);
  return () => { hearListeners.delete(listener); };
}

export function setEndpointDucked(conversationKey: string, ducked: boolean): void {
  if (ducked) duckedEndpoints.add(conversationKey);
  else duckedEndpoints.delete(conversationKey);
  applyGain(conversationKey);
}

// ── reads ───────────────────────────────────────────────────────────────────

export function isFloorHolder(conversationKey: string): boolean {
  return floorHolder === conversationKey;
}

export function isVoicing(conversationKey: string): boolean {
  return (
    (floorHolder === conversationKey && currentSource !== null) ||
    owedHearingFor(conversationKey).length > 0
  );
}

export function floorHolderKey(): string | null {
  return floorHolder;
}

/**
 * How many speech segments this conversation has ever admitted.
 *
 * The door uses it to send exactly ONE stop frame per gesture: a repeat with no
 * new speech in between is the same episode, and a stop after new speech is a
 * new one. Measured on the live host, the old rule (a boolean that had to be
 * cleared again) produced fourteen frames for one gesture — `repeat=true` ×13,
 * all naming one generation — which is what made Stop look dead.
 */
export function admissionCount(conversationKey: string): number {
  return admissions.get(conversationKey) ?? 0;
}

/** Test seam only: drop every in-memory fact so one case cannot see another's. */
export function __resetPlaybackAuthorityForTests(): void {
  playbackLifecycleOff?.();
  playbackLifecycleOff = null;
  resumingContext = null;
  stopCurrentNode();
  items.clear();
  admissions.clear();
  grantedItems.clear();
  wantedAudio.clear();
  requestedAudio.clear();
  replayKept.clear();
  failedAttempts.clear();
  failureReporter = null;
  playbackOffsets.clear();
  outputGains.clear();
  mutedEndpoints.clear();
  muteListeners.clear();
  hearListeners.clear();
  duckedEndpoints.clear();
  readingByEndpoint.clear();
  activeOutputTurns.clear();
  explicitGrants.clear();
  observers.clear();
  readingObservers.clear();
  floorHolder = null;
  currentKey = null;
  currentSource = null;
  currentEdge = null;
  currentStartedAt = 0;
  stoppingCurrent = false;
  arrivalOrdinal = 0;
  focusResolver = () => false;
  focusedKey = null;
  pendingDeparture = null;
  speechFetcher = null;
  speechLister = null;
  floorAsker = null;
  floorWait?.abort.abort();
  floorWait = null;
  freeFloor = null;
  playbackNoter = null;
  lastStart = null;
  pendingReplays.clear();
  audioCtx = null;
  contextNeedsRenewal = false;
}

/** Test seam only: install a stand-in AudioContext. */
export function __setAudioContextForTests(ctx: AudioContext | null): void {
  audioCtx = ctx;
}
