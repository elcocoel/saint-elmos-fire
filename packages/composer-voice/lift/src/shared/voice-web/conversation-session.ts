'use client';

// Adapted from the voice service's reference client (working production pattern):
// continuous mic streaming over WebSocket, server-side VAD + STT + EOU,
// client-side echo correlation via AudioWorklet. Barge-in is DUCK-THEN-
// CONFIRM: a sustained-loudness trigger ducks playback and streams the
// candidate audio; the engine's speech verdict (`speech_start` — Silero,
// pVAD-gated when Voice ID is enrolled) confirms the stop, or the duck
// times out and playback swells back (noise never silences the reply).
//
// The mic is NOT owned here — it lives in the shared `MicBus`
// (`./mic-bus`), which captures once and grants one exact
// session an owner-tokened exclusive route. This session owns only its
// WebSocket + route lease, so background sessions stay warm without hearing
// the operator. Playback is NOT
// owned here either — TTS chunks go to the shared floor arbiter
// (`./floor-arbiter`) so only ONE conversation is audible at a time.
// Both keep audio routing under INTERACTION sovereignty regardless of
// which transport (SSE turn or voice WS) produced the sound.

import {
  completeOutputTurn,
  enqueueConversationAudio,
  ensureAudioContext as ensureFloorAudioContext,
  renewAudioContext as renewFloorAudioContext,
  isFloorHolder,
  setEndpointDucked,
  setEndpointOutputMuted,
} from "./floor-arbiter";
import {
  admissionCount,
  bargePlayback,
  floorHolderKey,
  isVoicing,
  noteTransportDetached,
  replyStart,
  settleTurn,
  stopPlayback,
  subscribePlaybackObservers,
  type SpeechIdentity,
} from "./playback-authority";
import {
  acquireMic,
  claimMicTarget,
  getMicSampleRate,
  isEchoFrame,
  releaseMic,
  releaseMicTarget,
  setMicMuted as setMicBusMuted,
  type MicTargetLease,
} from "./mic-bus";
import {
  createVoiceIdGateSignal,
  createVoiceSignalMeter,
  type VoiceIdGatePort,
  type VoiceSignalPort,
} from "./voice-signal";
import { voiceSubprotocols, type SubprotocolBuilder } from "./wire";
import {
  createVoiceDispatchAuthority,
  type VoiceDispatchMode,
} from "./voice-dispatch-authority";
import {
  createVoiceInferenceSourceIntent,
  type InferenceSourceChoice,
} from "./voice-inference-source-intent";
import { connectionMeasurements } from "./connection-measurements";
import { recordPushToTalkEvent } from "./push-to-talk-telemetry";
import {
  decodeVoiceInboundEvent,
  parseVoiceInboundMessage,
  VoiceMediaAssembler,
  type VoiceIdGateState,
  type VoiceIdSetupReading,
  type VoiceInboundEvent,
  type VoiceSpeechIdentity,
  type VoiceTransportDiagnostic,
} from "./voice-protocol";
import { describeError } from "./errors";
import { rememberIncarnation } from "./incarnation-memory";
import { f32ToB64, rms } from "./capture-utils";
import {
  isAuthenticationLoss,
  isDefinitiveCredentialRefusal,
  requireVoiceToken,
  VOICE_CREDENTIAL_LOST,
  VOICE_SESSION_ERROR,
} from "./voice-auth";
import {
  browserCredentialWakeSource,
  CREDENTIAL_REFRESH_FLOOR_MS,
  nextCredentialRefreshMs,
  shouldRenewOnWake,
  type CredentialWakeSource,
} from "./credential-refresh";
import {
  wireCapabilities,
  type VoiceWireAdapter,
  type VoiceWireCapabilities,
} from "./wire-capabilities";

/**
 * A typed, PURELY MECHANICAL wire translation for one voice service protocol,
 * plus the capability facts this ONE session degrades against. An adapter may
 * translate and filter messages and declare what its wire can express — it
 * may never touch capture, framing, barge-in, focus, mic routing, mute,
 * playback, or lifecycle: those live here and only here.
 */
export type { VoiceWireAdapter, VoiceWireCapabilities } from "./wire-capabilities";

const BARGE_IN_RMS_THRESHOLD = 0.05;
// Sustained-speech gate. At 16 kHz / 512-sample frames (32 ms each), an
// impulse — a dropped pan, a door slam, a keyboard clack — clears the RMS
// threshold for a short burst and decays, while live speech holds energy
// across syllable dips. Barge-in therefore requires ACTIVE-of-WINDOW loud
// frames (~320 ms of voiced energy inside a ~450 ms window), not a
// momentary burst; frames the correlator flags as speaker echo never
// count. Costs a real barge-in ~⅓ s of extra playback — the price of not
// being silenced by kitchen noise.
const BARGE_IN_WINDOW_FRAMES = 14;
const BARGE_IN_ACTIVE_FRAMES = 10;
const PRE_INTERRUPT_FRAMES = 20;
const ROLLING_BUFFER_MAX = 30;
// DUCK-THEN-CONFIRM: a loudness trigger is only a barge CANDIDATE. Playback
// ducks (never stops) while the candidate audio streams to the engine, whose
// speech verdict — Silero, pVAD-gated when Voice ID is enrolled — comes back
// as a `speech_start` event and confirms the full stop. No verdict within
// the window ⇒ it was noise: volume swells back and the reply never lost
// its voice. The engine's detector needs ~½s of audio to judge; 1.5s is a
// comfortable ceiling on how long noise can keep playback ducked.
const BARGE_CONFIRM_TIMEOUT_MS = 1500;
const CAPTURE_READY_TIMEOUT_MS = 10_000;
/** Fire: the most first words kept while the line opens, in microphone frames (32 s); the oldest go first. */
const FIRST_WORDS_MAX = 1_000;

/** Fire: how loud and how long a sound was, for the engine's log: the frames over the talk-over threshold. */
function measureSound(frames: Float32Array[]): { level_db?: number; length_s: number } {
  const levels = frames.map(rms);
  const loud = levels.filter((level) => level > BARGE_IN_RMS_THRESHOLD);
  if (loud.length === 0) return { length_s: 0 };
  const first = levels.findIndex((level) => level > BARGE_IN_RMS_THRESHOLD);
  const last = levels.length - 1 - [...levels].reverse().findIndex((level) => level > BARGE_IN_RMS_THRESHOLD);
  const samples = frames.slice(first, last + 1).reduce((sum, frame) => sum + frame.length, 0);
  return {
    level_db: 10 * Math.log10(loud.reduce((sum, level) => sum + level * level, 0) / loud.length),
    length_s: samples / getMicSampleRate(),
  };
}
const FLUSH_RECEIPT_TIMEOUT_MS = 10_000;
// A dropped wire is redialled on THIS schedule and then given up on — about
// half a minute, long enough for a tunnel flap or a runtime restart. It is a
// list, not a policy engine: five attempts, then the close is reported exactly
// as it always was.
const REDIAL_DELAYS_MS = Object.freeze([500, 1_500, 4_000, 8_000, 15_000]);
// Closes the far side CHOSE are not transport loss and are never redialled:
// 1000 is a deliberate end ("superseded", "session time limit reached" — a
// redial there would fight the socket that replaced this one), 1005 is a close
// frame that named no reason, and 1008 is a refusal that would simply repeat.
const DELIBERATE_PEER_CLOSES: ReadonlySet<number> = new Set([1000, 1005, 1008]);

export type VoiceLiveState = 'quiet' | 'started' | 'starting' | 'speaking' | 'stopping' | 'stop';

export type VoiceIdStatus = {
  enrolled: boolean;
  active: boolean;
  strategy?: string;
  encoder: boolean;
  enrolling: boolean;
  error?: string;
} & VoiceIdSetupReading;

/**
 * What this boundary knows about a close, and nothing it does not. `deliberate`
 * is the ONE inference this session is entitled to make — it knows whether ITS
 * OWN {@link AudioSession.stop} produced this close — so a binding never has to
 * re-derive it from a code or a timing guess. `code`/`reason` are the raw
 * `CloseEvent` fields when this observation came from an actual close
 * handshake; a deliberate stop notifies before the browser's handshake
 * completes, so it carries neither. This is transport evidence, not a verdict:
 * it says the wire changed state, never what happened to the turn it carried.
 */
export type VoiceCloseObservation = {
  deliberate: boolean;
  code?: number;
  reason?: string;
  /**
   * Present only on a session that asked for
   * {@link AudioSessionOptions.recoverTransport}, and still nothing but
   * transport evidence:
   *
   *  - `redialling` — the wire dropped and the SESSION CONTINUES. Its
   *    microphone claim and route lease stand; a binding must not retire it.
   *    Reported once per outage, at the drop, because that instant is the only
   *    one at which "whatever this socket was carrying will not be answered on
   *    it" is true.
   *  - `abandoned` — every redial failed; the session is over. The drop itself
   *    was already reported, so this is NOT a second drop: anything a binding
   *    did at `redialling` must not be done again for work begun since.
   */
  recovery?: 'redialling' | 'abandoned';
};

export type AudioSessionCallbacks = {
  onText?: (role: 'operator' | 'assistant', text: string, complete: boolean, identity?: { correlationKey?: string; turnId?: string }) => void;
  onState?: (state: VoiceLiveState) => void;
  onProgress?: (text: string) => void;
  /** A faithful runtime envelope event over voice, delivered RAW: the door
   *  binds it to its own envelope dispatcher (the same one its SSE path
   *  uses), so this package carries no product envelope vocabulary. */
  onEnvelopeEvent?: (data: Record<string, unknown>) => void;
  onError?: (msg: string) => void;
  /** The wire is gone — {@link VoiceCloseObservation}. This is a transport
   *  fact, never a lifecycle one: a binding may react (reconnect, note
   *  connectivity), but must not treat it as a turn outcome. */
  onClose?: (observation: VoiceCloseObservation) => void;
  /** A redial succeeded (see {@link VoiceCloseObservation.recovery}): the same
   *  session is live again on a new socket. */
  onTransportRestored?: () => void;
  /** A reply ended. Phrases the engine logged without sending (muted, or commentary dropped when the turn settled)
   *  are recovered from the log as history, each with its Play control. */
  onOutputEnd?: () => void;
  /**
   * The capture runtime stopped this conversation's playback because the
   * operator spoke over it.
   *
   * Barge-in is a CONTROL FACET, not a private detail of capture: it must
   * resolve the same live turn an explicit stop or a cancel resolves, and the
   * surface above owns that resolution. This reports the fact; it does not ask
   * for anything, and the playback stop has already happened (the engine has
   * been told too), so a binding must not re-issue either.
   */
  onBargeIn?: () => void;
  /** Voice ID (only-my-voice) status pushes: on session start and after
   *  every enroll verb. */
  onVoiceId?: (status: VoiceIdStatus) => void;
  /**
   * Called by the session when a TTS chunk arrives, so it can ask the
   * VM "is this conversation the operator's current focus?" The answer drives
   * whether the floor arbiter auto-claims the floor for this conversation or
   * just queues the chunk silently. If absent, the chunk is queued and
   * never auto-claims — the operator must select to play.
   */
  isFocused?: () => boolean;
};

export type AudioSessionStartOptions = {
  inputDeviceId?: string;
  outputDeviceId?: string;
  voiceMode: VoiceMode;
  /** Fire: the surface says it listens from the press on, so what is said between the microphone opening and the
   *  engine being ready is kept, in memory, and goes first ({@link AudioSession.attachMic}). Asked as the microphone
   *  opens: may this page hear yet? If not, its words are kept from its next attach on. */
  keepFirstWords?: () => boolean;
};

/**
 * The three named voice modes (DESIGN-VOICE-MODES.md §1). Two orthogonal
 * capture and dispatch gates under the hood, surfaced as three modes:
 * Conversation (vad+auto), Push to talk (hold+release), Dictation (vad+manual).
 */
export type VoiceMode = 'conversation' | 'push-to-talk' | 'dictation';

function dispatchModeForVoiceMode(mode: VoiceMode): VoiceDispatchMode {
  if (mode === 'dictation') return 'manual';
  if (mode === 'push-to-talk') return 'release';
  return 'auto';
}

/** Literal temporary production pipelines exposed by Voice settings. */
/** Backend-catalogued voice-box identity. */
export type SpeechPipeline = string;

export type AudioSessionOptions = {
  /**
   * Mint a fresh bearer for a DIRECT edge `/ws` dial. A browser can't set an
   * Authorization header on a WebSocket, so the token rides the
   * `Sec-WebSocket-Protocol` subprotocol as `bearer, <token>`; the edge verifies
   * it and relays to the user's host. Omitted / resolving to null on the
   * same-origin proxy path, which injects auth server-side. Shared by every voice lane.
   *
   * ALSO the renewal minter. The socket lives for a whole conversation while
   * this credential lives 60s, so it is asked again before every expiry with
   * `{ skipCache: true }` — Clerk's documented way to force a genuinely new
   * token rather than the cached one it is about to invalidate. A door whose
   * getter ignores the argument keeps working; it just re-mints less often
   * than it could.
   */
  getToken: (options?: { skipCache?: boolean }) => Promise<string | null>;
  /** Where "the page came back" comes from. Injected only so the renewal can
   *  be exercised without a DOM; defaults to the real browser events. */
  credentialWake?: CredentialWakeSource;
  /** Door-owned subprotocol construction (deployment lane pairs ride here).
   *  Defaults to the bare bearer pair. */
  subprotocols?: SubprotocolBuilder;
  /** The wire this conversation's voice service speaks — a mechanical
   *  translation/filter (see {@link VoiceWireAdapter}), never a second
   *  lifecycle. Absent, the session speaks the full-duplex protocol. */
  wire?: VoiceWireAdapter;
  /**
   * Redial an unexpectedly dropped socket instead of ending the session.
   * OPT-IN: a binding that treats `onClose` as the end of its session keeps
   * exactly that contract unless it asks for this, and one that asks must read
   * {@link VoiceCloseObservation.recovery} and must dial through a resolver
   * (see {@link VoiceDialTarget}) — a string target is never redialled.
   */
  recoverTransport?: boolean;
};

/**
 * Where a socket for this conversation dials.
 *
 * A plain string is the address the session was built with, and that is all it
 * can ever be: a conversation that is re-keyed after the session opens (a
 * placeholder becoming its canonical id, the SAME session object carried
 * across) leaves the string naming a conversation the session is no longer on.
 * Dialling it again would reach the wrong conversation — for a placeholder, a
 * brand-new one — so **a session built on a string never redials.**
 *
 * A RESOLVER is asked at every dial and answers from whatever the binding
 * already keeps current; this session holds no second copy of the identity. It
 * answers `null` when it cannot name the conversation the session is on, and
 * for a `redial` that is a refusal: the close is reported exactly as it always
 * was, because going quiet is strictly better than speaking into the wrong
 * conversation.
 */
export type VoiceDialTarget = string | ((dial: 'open' | 'redial') => string | null);

export type AudioSession = {
  /** What this session's wire can express, resolved. Every caller that would
   *  otherwise ask "which protocol is this?" reads a fact here instead. */
  capabilities: VoiceWireCapabilities;
  /** Read-only voice energy derived from this session's exact routed frames. */
  voiceSignal: VoiceSignalPort;
  /** Read-only engine verdict for this session's installed speaker gate. */
  voiceIdGate: VoiceIdGatePort;
  start: (opts: AudioSessionStartOptions) => Promise<void>;
  stop: () => void;
  interrupt: () => void;
  /** Response audio delivered outside this session's wire, attributed to the
   *  voice it carries. Honors barge-in suppression like wire media. */
  deliverAudio: (audio: string, voicingId: string, identity?: SpeechIdentity) => Promise<boolean>;
  /** Make this the speak-target — route the shared mic to this session. */
  attachMic: () => Promise<boolean>;
  /** Commit the current capture and yield the mic WITHOUT ending the session:
   *  the WebSocket stays open and the conversation keeps reasoning. An intentional
   *  Push-to-Talk release calls this, so it flushes and, in release-dispatch
   *  posture, sends the turn. Navigation must use abortMic instead. */
  detachMic: () => Promise<boolean>;
  /** Non-committing yield: stop capture and tell the engine to DISCARD
   *  whatever was buffered (audio, partial transcript, pending VAD segment)
   *  instead of finalizing it. Used for cancelled holds and navigation
   *  handoffs, never for an intentional release. */
  abortMic: () => void;
  setMicMuted: (muted: boolean) => void;
  setOutputMuted: (muted: boolean) => void;
  /** The person's mute of Fire's voice. The engine stops rendering the reply speaking now (to its end) and every
   *  reply while muted; what already sounds here stops. Unmuted, the next reply speaks. Replayed on every socket. */
  setReplyMuted: (muted: boolean) => void;
  /**
   * Send a typed turn over the live voice socket. The engine skips STT and
   * runs the same think→speak path a spoken utterance takes, so the reply
   * comes back SPOKEN (the HTTP /turn lane has no TTS — it runs on the text
   * host). Returns false when the socket isn't open, so the caller can fall
   * back to the HTTP turn lane.
   *
   * `images` carries operator attachment references — the `/upload`-minted
   * paths the HTTP `/turn` body calls `images` — so a screenshot pasted into
   * the composer while voice is live reaches the SAME reasoning turn instead
   * of having to be described out loud. The engine admits them against this
   * account's own storage and refuses the turn (visibly) if it cannot.
   */
  sendText: (text: string, images?: string[], correlationKey?: string) => boolean;
  /** Apply the operator's one displayed voice mode to this physical socket. */
  setVoiceMode: (mode: VoiceMode) => void;
  /**
   * Dictation posture (DESIGN-VOICE-MODES.md): manual keeps the engine
   * transcribing (partials + finals stream as `text` events) but suppresses
   * the auto-dispatched reply turn — the operator's explicit Send dispatches
   * via {@link sendText}. Applies live on the open socket and re-asserts on
   * start(), so the posture survives (re)connection.
   */
  setDispatchManual: (manual: boolean) => void;
  /** Push-to-Talk posture: VAD may transcribe while held, but only detachMic's
   *  explicit flush dispatches the turn. */
  setDispatchOnFlush: (onFlush: boolean) => void;
  /** Conversation-local permission posture. The engine applies it to turns on
   *  this socket without rewriting the conversation's persisted identity. */
  setPermissionMode: (mode: string) => void;
  // No `setModelIntent` / `setEffortIntent` (2026-09-02): a voice socket holds
  // no model or effort. The one current inference choice is authored through
  // settings and read by the engine per action, on every lane.
  /** Per-action custody. Null returns authority to the router. */
  setInferenceSourceIntent: (source: InferenceSourceChoice | null) => void;
  /**
   * The workspace resources this browser tab is holding RIGHT NOW — the voice
   * counterpart of the HTTP turn's `workspaceResourceIds` field.
   *
   * A claim to REACH, never a grant: the engine resolves the canonical grant
   * per call. It updates only this connection's mutable observation; the NEXT
   * committed turn snapshots it, so a folder granted or forgotten mid-turn
   * affects the following turn and never the one already running. Re-asserted on
   * every (re)connection, like the dispatch/permission/model postures, so a
   * socket that reconnects mid-conversation does not silently drop the tab's
   * holdings.
   */
  setWorkspaceResources: (resources: readonly string[]) => void;
  setOperatorOrigin: (origin: Record<string, unknown> | undefined) => void;
  /** Voice ID enrollment verbs — the engine buffers raw mic audio between
   *  start and finish (never turning it into a turn), computes the speaker
   *  embedding, and answers with a `voice_id` status event. */
  enrollStart: () => void;
  enrollFinish: () => void;
  enrollCancel: () => void;
  enrollClear: () => void;
};

export function createAudioSession(
  wsUrl: VoiceDialTarget,
  conversationId: string,
  getPlaybackKey: () => string,
  callbacks: AudioSessionCallbacks,
  options: AudioSessionOptions
): AudioSession {
  const dialUrl = (dial: 'open' | 'redial'): string | null =>
    typeof wsUrl === 'function' ? wsUrl(dial) : wsUrl;
  /** Asked at the drop and again at every attempt — never remembered. */
  const canRedialNow = (): boolean =>
    options.recoverTransport === true && typeof wsUrl === 'function' && wsUrl('redial') !== null;
  const speechPipeline = (() => {
    try {
      return new URL(dialUrl('open') ?? '').searchParams.get('speech_pipeline') ?? undefined;
    } catch {
      return undefined;
    }
  })();
  const connectionProbe = connectionMeasurements.probe(getPlaybackKey);
  let ws: WebSocket | null = null;
  const wire = options.wire;
  const capabilities = wireCapabilities(wire);
  const dispatchAuthority = createVoiceDispatchAuthority();
  const inferenceSourceIntent = createVoiceInferenceSourceIntent();
  const voiceSignalMeter = createVoiceSignalMeter();
  const voiceIdGateSignal = createVoiceIdGateSignal();
  let isListening = false;
  // Mic keep-alive claim. Tracked so we release the shared mic exactly once
  // (stop() and an unexpected socket close must not double-release).
  let micAcquired = false;
  // ── startup attempt ownership ───────────────────────────────────────────
  //
  // `start()` awaits three things this session does not hold yet — the shared
  // microphone, a freshly minted credential, and the socket handshake — and the
  // operator may end the session at any point between them. The attempt is
  // therefore TOKENED: `stop()` invalidates whatever attempt is in flight the
  // instant it is called (before its own early return, because the whole point
  // is the state where there is not yet a socket or a listening session to tear
  // down), and every stage re-reads the token after its await. A superseded
  // stage releases exactly what IT took, installs no socket and no route, and
  // reports no readiness.
  let startAttempt = 0;
  // Concurrent opens share ONE attempt. A Push-to-Talk hold-to-open and the
  // door's own toggle can both ask inside one gesture, and two attempts would
  // take two microphone claims and open two sockets — one of which nothing
  // would ever release.
  let startInFlight: Promise<void> | null = null;
  // Exact 1:1 route ownership. Replacing a target invalidates the older lease;
  // its delayed close/detach can then release only itself, never its successor.
  let micTargetLease: MicTargetLease | null = null;
  // Fire: the first words. While this session opens (`keepsFirstWords`), its microphone's frames wait here, each with
  // what was true as it was heard, and go to the engine, in order, once the mic is attached and the engine has
  // acknowledged the posture. Whatever lets go of the route (a stop, a cancel, another chat, a lost focus), a mute, another
  // posture and a lost line drop them. Never for Push to Talk, and only for this first opening: nothing said
  // across an outage is kept.
  type HeardAs = { echo: boolean; replySounds: boolean };
  let firstWords: { frame: Float32Array; as: HeardAs }[] | null = null;
  let keepsFirstWords = false;
  /** The mic is attached and only the engine's answer is missing: the kept words go with it, however late. */
  let firstWordsDue = false;
  let closeNotified = false;
  // Transport recovery. A Stop clears `isListening` and `redialing`, which is
  // what makes a pending timer, a mint in flight and a late socket inert.
  let socketsConstructed = 0;
  let redialAttempt = 0;
  let redialing = false;
  let redialTimer: ReturnType<typeof setTimeout> | undefined;
  const pendingFlushReceipts = new Map<string, {
    resolve: (accepted: boolean) => void;
    timer: ReturnType<typeof setTimeout>;
  }>();
  let flushSequence = 0;
  let pendingCaptureReady: {
    resolve: (ready: boolean) => void;
    timer: ReturnType<typeof setTimeout>;
  } | null = null;

  function settleCaptureReady(ready: boolean): void {
    const pending = pendingCaptureReady;
    if (!pending) return;
    pendingCaptureReady = null;
    clearTimeout(pending.timer);
    if (ready && capabilities.acknowledgesDispatch) connectionProbe.captureReady();
    pending.resolve(ready);
  }

  function awaitCaptureReady(): Promise<boolean> {
    settleCaptureReady(false);
    return new Promise((resolve) => {
      const timer = setTimeout(() => settleCaptureReady(false), CAPTURE_READY_TIMEOUT_MS);
      pendingCaptureReady = { resolve, timer };
    });
  }

  function settleFlushReceipt(id: string, accepted: boolean): void {
    const pending = pendingFlushReceipts.get(id);
    if (!pending) return;
    pendingFlushReceipts.delete(id);
    clearTimeout(pending.timer);
    pending.resolve(accepted);
  }

  function settleAllFlushReceipts(accepted: boolean): void {
    for (const id of [...pendingFlushReceipts.keys()]) settleFlushReceipt(id, accepted);
  }

  function awaitFlushReceipt(id: string): Promise<boolean> {
    return new Promise((resolve) => {
      const timer = setTimeout(
        () => settleFlushReceipt(id, false),
        FLUSH_RECEIPT_TIMEOUT_MS,
      );
      pendingFlushReceipts.set(id, { resolve, timer });
    });
  }
  function notifyCloseOnce(observation: VoiceCloseObservation): void {
    if (closeNotified) return;
    closeNotified = true;
    floorNotesOff?.();
    floorNotesOff = null;
    callbacks.onClose?.(observation);
  }
  function reportTransportDiagnostic(diagnostic: VoiceTransportDiagnostic): void {
    sendJson({
      event: 'transport_diagnostic',
      stage: diagnostic.stage,
      id: 'id' in diagnostic ? diagnostic.id : undefined,
      index: 'index' in diagnostic ? diagnostic.index : undefined,
      message_bytes: 'messageBytes' in diagnostic ? diagnostic.messageBytes : undefined,
      expected_chunks: 'expectedChunks' in diagnostic ? diagnostic.expectedChunks : undefined,
      received_indices: 'receivedIndices' in diagnostic ? diagnostic.receivedIndices : undefined,
      missing_indices: 'missingIndices' in diagnostic ? diagnostic.missingIndices : undefined,
      received_bytes: 'receivedBytes' in diagnostic ? diagnostic.receivedBytes : undefined,
      duration_ms: 'durationMs' in diagnostic ? diagnostic.durationMs : undefined,
      parse_failure_count: 'parseFailureCount' in diagnostic ? diagnostic.parseFailureCount : undefined,
      parse_failure_bytes: 'parseFailureBytes' in diagnostic ? diagnostic.parseFailureBytes : undefined,
    });
  }

  /**
   * The dispatch posture is acknowledged — capture may transmit.
   *
   * ONE path, whichever side proved it: the engine's `dispatch_state` receipt
   * on a wire that acknowledges, or this side's own confirmation on a wire
   * that does not carry the handshake at all. The degradation is mechanical
   * and total: without it, selecting any posture on such a wire would leave
   * the transmit gate closed forever, waiting on a receipt the protocol has
   * no way to send.
   */
  function confirmDispatchPosture(mode: VoiceDispatchMode): void {
    const confirmed = dispatchAuthority.confirm(mode);
    if (confirmed && firstWordsDue) sendFirstWords();
    if (confirmed && micTargetLease !== null) settleCaptureReady(true);
    recordPushToTalkEvent('dispatch_receipt', { mode });
  }

  function releaseMicRoute(): void {
    settleCaptureReady(false);
    voiceSignalMeter.reset();
    voiceIdGateSignal.reset();
    const lease = micTargetLease;
    micTargetLease = null;
    firstWords = null;
    firstWordsDue = false;
    if (lease !== null) releaseMicTarget(lease);
  }
  function dropFirstWords(): void {
    firstWords = null;
    firstWordsDue = false;
    keepsFirstWords = false;
  }
  /** The microphone is open and the line is not: hear for this session already. */
  function hearFirstWords(): void {
    if (!keepsFirstWords || firstWords || dispatchAuthority.desired() === 'release') return;
    releaseMicRoute();
    firstWords = [];
    micTargetLease = claimMicTarget(getPlaybackKey(), onFrame);
  }
  function sendFirstWords(): void {
    const kept = firstWords;
    dropFirstWords();
    for (const { frame, as } of kept ?? []) {
      // Heard under a reply that has ended since: as live, only a talk-over would have gone out.
      if (as.replySounds && !isFloorHolder(getPlaybackKey())) continue;
      hearFrame(frame, as);
    }
  }
  const mediaAssembler = new VoiceMediaAssembler(reportTransportDiagnostic);
  // The chunked transfers this session has admitted, so a stop can forget the
  // ones that will never complete instead of leaking them.
  const openTransfers = new Set<string>();
  /** The admission count this session last sent a stop frame at. `-1` means
   *  "never", so the first gesture always reaches the engine — including when
   *  this side has nothing decoded and the engine is mid-render. */
  let lastStopAdmissions = -1;
  //
  // `playbackSuppressed` USED TO LIVE HERE, and it is gone.
  //
  // It was a session-scoped boolean set by every Stop, barge and socket close,
  // and cleared by exactly three things: `start()`, a 10-second timer armed only
  // on the verdict-less barge path, and an inbound operator transcript. The
  // engine never echoes an operator transcript for a TYPED turn
  // (`_handle_text_input`: "No user text event is echoed back"), so the sequence
  // "press Stop, then type" left every later reply's audio silently discarded,
  // indefinitely, with no error anywhere.
  //
  // Nothing replaces it. Stop now names the segments that are admitted RIGHT
  // NOW and moves them to `stopped` in the one authority; a later turn arrives
  // as new segments with new identities and cannot be reached by a command that
  // was issued before they existed. The loss mode is unreachable by
  // construction rather than bounded by a timer.
  let pendingPlaybackEnqueues = 0;
  let outputEndPending = false;

  function completeOutputWhenPlaybackIsReady(): void {
    if (!outputEndPending || pendingPlaybackEnqueues > 0) return;
    outputEndPending = false;
    completeOutputTurn(getPlaybackKey());
  }

  const rollingBuffer: Float32Array[] = [];
  const pushRolling = (frame: Float32Array) => {
    rollingBuffer.push(Float32Array.from(frame));
    if (rollingBuffer.length > ROLLING_BUFFER_MAX) rollingBuffer.shift();
  };
  const getRecentRolling = (n: number): Float32Array[] =>
    rollingBuffer.slice(Math.max(0, rollingBuffer.length - n));
  const clearRolling = () => { rollingBuffer.length = 0; };

  let bargeInWindow: boolean[] = [];
  const resetBargeGate = () => { bargeInWindow = []; };
  const analyseBargeIn = (frame: Float32Array, echo: boolean): Float32Array[] | null => {
    const active = !echo && rms(frame) > BARGE_IN_RMS_THRESHOLD;
    bargeInWindow.push(active);
    if (bargeInWindow.length > BARGE_IN_WINDOW_FRAMES) bargeInWindow.shift();
    let activeCount = 0;
    for (const a of bargeInWindow) if (a) activeCount++;
    if (activeCount >= BARGE_IN_ACTIVE_FRAMES) {
      resetBargeGate();
      return [Float32Array.from(frame)];
    }
    return null;
  };

  // Barge-candidate state (duck-then-confirm). `duckedKey` pins the playback
  // key that was ducked so a mid-candidate session re-key can't strand a
  // ducked gain node.
  let bargeCandidate = false;
  let bargeConfirmTimer: ReturnType<typeof setTimeout> | null = null;
  let duckedKey: string | null = null;

  // Fire: a possible talk-over the engine never confirmed leaves one line in the engine's log (`talk_over` frames,
  // talk_over.py), with no words. Three small frames, each once per event and never per audio frame; nothing waits for
  // them, and the sound is measured once, after the reply is back at its level.
  let talkOver: { started?: string; replySeconds?: number; heard: Float32Array[]; timer: ReturnType<typeof setTimeout> } | null = null;
  let floorNotesOff: (() => void) | null = null;
  const noteTalkOver = (note: Record<string, unknown>) => {
    try {
      if (capabilities.controlFrames) sendJson({ event: 'talk_over', ...note });
    } catch {} // a note may never reach the voice
  };
  function talkOverBegins(heard: Float32Array[]): void {
    const reply = replyStart(getPlaybackKey());
    // The rolling buffer is shorter than the wait for a verdict: read it once half way and once at the end.
    const timer = setTimeout(() => talkOver?.heard.push(...rollingBuffer), BARGE_CONFIRM_TIMEOUT_MS / 2);
    (timer as { unref?: () => void })?.unref?.();
    talkOver = { started: reply?.how, replySeconds: reply ? (Date.now() - reply.at) / 1000 : undefined, heard: [...heard], timer };
  }
  function talkOverEnds(ended?: 'no-answer' | 'mic-off' | 'reply-over'): void {
    const was = talkOver;
    talkOver = null;
    if (!was) return;
    clearTimeout(was.timer);
    if (!ended) return; // confirmed, or the reply was stopped
    try {
      noteTalkOver({ at: 'unconfirmed', ended, started: was.started, reply_s: was.replySeconds, ...measureSound([...new Set([...was.heard, ...rollingBuffer])]) });
    } catch {} // a note may never reach the voice
  }

  // Fire: speech the engine heard while a reply sounds and this session is not holding the floor: this page will not stop
  // that reply (it stops one only on its own candidate). One `talk_over` frame per utterance (`speech_start` comes once),
  // with the keys only: who holds the floor, this session's playback key, and how the sounding reply started.
  function talkOverUnheld(): void {
    try {
      const holder = floorHolderKey();
      if (holder === null || !isVoicing(holder)) return; // nothing sounds: an ordinary onset
      const key = getPlaybackKey();
      const reply = replyStart(holder);
      noteTalkOver({ at: 'unheld', holder, key, own: holder === key, started: reply?.how,
        reply_s: reply ? (Date.now() - reply.at) / 1000 : undefined });
    } catch {} // a note may never reach the voice
  }

  const cancelBargeCandidate = (ended?: 'no-answer' | 'mic-off' | 'reply-over') => {
    if (bargeConfirmTimer) {
      clearTimeout(bargeConfirmTimer);
      bargeConfirmTimer = null;
    }
    bargeCandidate = false;
    if (duckedKey) {
      setEndpointDucked(duckedKey, false);
      duckedKey = null;
    }
    talkOverEnds(ended);
  };

  function beginBargeCandidate(burst: Float32Array[]) {
    duckedKey = getPlaybackKey();
    setEndpointDucked(duckedKey, true);
    bargeCandidate = true;
    noteTalkOver({ at: 'sound' });
    // Ship the utterance onset (pre-roll) + trigger burst so the engine's
    // detector judges the real beginning, then keep streaming per-frame.
    const pre = getRecentRolling(PRE_INTERRUPT_FRAMES);
    pre.forEach((c) => sendJson({ event: 'media', audio: f32ToB64(c) }));
    burst.forEach((c) => sendJson({ event: 'media', audio: f32ToB64(c) }));
    clearRolling();
    bargeConfirmTimer = setTimeout(() => {
      // No speech verdict — noise. Swell back and re-arm the gate.
      bargeConfirmTimer = null;
      cancelBargeCandidate('no-answer');
      resetBargeGate();
    }, BARGE_CONFIRM_TIMEOUT_MS);
    talkOverBegins(pre);
  }

  function confirmBarge() {
    cancelBargeCandidate();
    // The DETECTOR stopped playback: this side heard sustained speech over the
    // reply and the engine's own verdict confirmed it. Not a person pressing
    // Stop.
    stopPlaybackForThisConversation(true, 'barge');
    callbacks.onBargeIn?.();
  }

  // The verdict-less posture: the wire cannot judge speech, so a sustained
  // burst stops playback NOW and ships the utterance onset for transcription.
  //
  // The 10-second "noise safety" timer that used to live here is DELETED. It
  // existed to release a latch that could otherwise never be released — and it
  // only ever armed on this one path, which is why the operator-Stop and
  // confirmed-barge paths had no release at all. There is no latch now: a barge
  // stops the segments that exist at that instant, and the next reply's segments
  // are new. Nothing has to expire for speech to work again.
  function beginImmediateBarge(burst: Float32Array[]) {
    const pre = getRecentRolling(PRE_INTERRUPT_FRAMES);
    pre.forEach((c) => sendJson({ event: 'media', audio: f32ToB64(c) }));
    burst.forEach((c) => sendJson({ event: 'media', audio: f32ToB64(c) }));
    clearRolling();
    // Also the detector, on a wire that cannot answer with a verdict.
    stopPlaybackForThisConversation(true, 'barge');
    callbacks.onBargeIn?.();
  }

  // Playback lives on the floor arbiter — we just hand chunks off and
  // ask "am I the holder?" when deciding whether to suppress mic.
  /**
   * Stop this conversation's playback.
   *
   * `source` names WHO stopped it, and travels on the frame. The engine used to
   * receive a person pressing Stop and this side's own detector barging as one
   * indistinguishable frame, so a host-log count of "playback stop (barge-in)"
   * was a combined number that could not answer whether the detector was
   * misfiring. Only the two rails that notify the server carry a source; the
   * local-only calls (socket close, an inbound stop we are merely echoing,
   * session teardown) send nothing and so name nothing.
   */
  function stopPlaybackForThisConversation(
    notifyServer: boolean,
    source?: 'operator' | 'barge',
  ) {
    cancelBargeCandidate();
    const key = getPlaybackKey();
    // ONE command, into the ONE authority, with its reason recorded. `barge` and
    // `operator` share a policy today and are still different facts — a host-log
    // count that cannot tell a misfiring detector from a person pressing a
    // button answers no question worth asking.
    if (source === 'barge') bargePlayback(key);
    else stopPlayback(key, 'operator');
    // Every transfer this session had open is now one nobody will finish.
    for (const id of openTransfers) mediaAssembler.abandon(id);
    openTransfers.clear();
    resetBargeGate();
    // ONE frame per EPISODE. Measured on the live host: fourteen frames for one
    // gesture (`repeat=true` ×13, all naming one generation), which is what made
    // Stop look dead — the door kept asking and nothing changed.
    //
    // An episode is bounded by ADMISSION, not by a latch: a repeat with no new
    // speech in between is the same episode, and the next turn's speech opens a
    // new one. The frame still goes out when this side has nothing decoded at
    // all — the engine may be mid-render, and its generation is the thing being
    // stopped, not our buffer.
    const admissions = admissionCount(key);
    if (notifyServer && admissions !== lastStopAdmissions) {
      lastStopAdmissions = admissions;
      sendJson({ event: 'stop', target: 'playback', source });
    }
  }

  function sendJson(payload: Record<string, unknown>): boolean {
    const encoded = wire?.encodeOutbound ? wire.encodeOutbound(payload) : payload;
    if (encoded === null) return false;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(encoded));
      return true;
    }
    return false;
  }

  // A frame handed up from the shared MicBus. Identical policy to the old
  // ScriptProcessor handler — barge-in when WE hold the floor, otherwise
  // stream to the server's VAD — but the capture graph now lives in MicBus.
  // Mic-mute is enforced at the bus (muted frames never reach here).
  function onFrame(frame: Float32Array) {
    const as = { echo: isEchoFrame(), replySounds: isFloorHolder(getPlaybackKey()) };
    if (firstWords) {
      firstWords.push({ frame, as });
      if (firstWords.length > FIRST_WORDS_MAX) firstWords.shift();
      return;
    }
    hearFrame(frame, as);
  }

  function hearFrame(frame: Float32Array, { echo, replySounds }: HeardAs) {
    if (!isListening || !ws || ws.readyState !== WebSocket.OPEN) return;
    // Privacy boundary: do not send microphone media while the door's desired
    // dispatch posture and the engine's acknowledged posture disagree.
    if (!dispatchAuthority.canTransmit()) return;
    voiceSignalMeter.observeFrame(frame, {
      sampleRate: getMicSampleRate(),
      echo,
    });
    pushRolling(frame);

    // Push to Talk (a long held message was lost). In this posture
    // the route is attached only while the person holds, so every frame here is
    // speech they asked to send. It always goes to the engine, never to barge
    // analysis: that path forwards only a burst and its pre-roll, so while a
    // reply was audible the rest of the hold never left this page. A reply still
    // sounding is stopped, as a barge would, without waiting for a verdict.
    if (dispatchAuthority.desired() === 'release') {
      if (isFloorHolder(getPlaybackKey())) stopPlaybackForThisConversation(true, 'barge');
      sendJson({ event: 'media', audio: f32ToB64(frame) });
      return;
    }

    // "Is OUR conversation currently audible?" — derived per-frame from the floor
    // arbiter rather than tracked as local state. Single source of truth.
    if (replySounds) {
      if (bargeCandidate) {
        // Ducked, awaiting the engine's speech verdict — keep the candidate
        // audio flowing (echo-filtered) so the detector has something to judge.
        if (!echo) {
          sendJson({ event: 'media', audio: f32ToB64(frame) });
        }
        return;
      }
      const burst = analyseBargeIn(frame, echo);
      if (burst) {
        // No verdict lane on this wire: the sustained-energy gate is the whole
        // judgement, so the candidate hard-confirms instead of ducking.
        if (capabilities.speechVerdict) beginBargeCandidate(burst);
        else beginImmediateBarge(burst);
      }
      return;
    }

    // Playback ended (or floor moved) while a candidate was pending — nothing
    // left to stop; tidy up and fall through to normal streaming.
    if (bargeCandidate) {
      cancelBargeCandidate('reply-over');
      resetBargeGate();
    }

    if (!echo) {
      sendJson({ event: 'media', audio: f32ToB64(frame) });
    }
  }

  // ── this conversation's own credential, kept fresh ────────────────────────
  //
  // The socket authorizes ONCE; the bearer it opened with lives 60 seconds and
  // the engine spends it on a canonical read for EVERY action. So the same
  // credential is re-minted from Clerk before each expiry and handed over this
  // already-authenticated channel. Clerk stays the only issuer; nothing here
  // stores, caches, or invents one.
  let credentialTimer: ReturnType<typeof setTimeout> | undefined;
  let credentialInFlight = false;
  /** Teardown for the wake subscriptions, live only while the loop is armed. */
  let credentialWakeOff: (() => void) | undefined;
  /** The last credential this session actually sent, so a wake can ask how
   *  much life is left instead of minting on every tab switch. */
  let lastCredential = '';
  /** Latched by a VERDICT about the person: this session may not capture again. */
  let credentialLost = false;

  /** Cancel the pending mint. NOT a teardown — re-arming uses this. */
  function clearCredentialTimer(): void {
    if (credentialTimer !== undefined) {
      clearTimeout(credentialTimer);
      credentialTimer = undefined;
    }
  }

  /**
   * End renewal entirely: no timer, no wakes.
   *
   * Deliberately distinct from {@link clearCredentialTimer}. Folding the wake
   * teardown into the timer cancel meant every RE-ARM silently unsubscribed the
   * wakes — so the first wake worked and the conversation was left with a
   * timer-only refresh again, which is the exact exposure the wakes exist to
   * close.
   */
  function stopCredentialRefresh(): void {
    clearCredentialTimer();
    credentialWakeOff?.();
    credentialWakeOff = undefined;
  }

  /**
   * A wake: the page came back, so the timer may have slept through an expiry.
   *
   * Not an unconditional mint. If the credential this session last sent is
   * still comfortably alive, the honest response is to re-arm from its own
   * `exp` — re-minting on every focus would spend a request per tab switch to
   * replace a token that is fine. It is only when the remaining life has
   * collapsed to the floor (which is exactly what a throttled timer leaves
   * behind) that a wake must actually renew.
   */
  function renewOnWake(): void {
    if (
      lastCredential
      && nextCredentialRefreshMs(lastCredential) > CREDENTIAL_REFRESH_FLOOR_MS
    ) {
      armCredentialRefresh(lastCredential);
      return;
    }
    // Coalesced by `credentialInFlight`: focus + visibilitychange + pageshow
    // all arrive on one un-occlusion and must not become three mints.
    void renewCredential();
  }

  /** Re-armed from a COMPLETED mint, on that token's own life — never stacked. */
  function armCredentialRefresh(token: string, delayMs?: number): void {
    clearCredentialTimer();
    const handle = setTimeout(
      () => void renewCredential(),
      delayMs ?? nextCredentialRefreshMs(token),
    );
    // A KEEP-FRESH TIMER MAY NEVER HOLD A RUNTIME OPEN. This chain re-arms
    // itself forever by design, so under Node (tests, SSR, any non-browser
    // host) an un-`unref`'d handle keeps the event loop alive after the work is
    // done and the process simply never exits. Caught exactly that way: a
    // consuming door's suite hung after 621 tests because a session opened with
    // an opaque test token armed the 240s ceiling and re-armed it forever.
    // Browsers have no `unref` and need none — the page owns the lifetime.
    (handle as { unref?: () => void })?.unref?.();
    credentialTimer = handle;
  }

  async function renewCredential(): Promise<void> {
    // One mint at a time: an expiry timer and a resumed tab must not become two
    // concurrent mints racing to re-authorize the same socket.
    if (credentialInFlight) return;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    credentialInFlight = true;
    let minted: string | null = null;
    try {
      // `skipCache` is the documented way to force a genuinely NEW token rather
      // than the cached one that is about to expire.
      minted = await options.getToken({ skipCache: true });
    } catch {
      minted = null;
    } finally {
      credentialInFlight = false;
    }
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    if (!minted) {
      connectionProbe.credential("credential_refresh_failed");
      // A mint that did not answer is not a sign-out — a signing-in session or
      // a network blip. Try again on the floor; declaring the conversation dead
      // here would end a working session for a transient failure.
      armCredentialRefresh('', CREDENTIAL_REFRESH_FLOOR_MS);
      return;
    }
    if (sendJson({ event: 'credential', token: minted })) {
      lastCredential = minted;
      armCredentialRefresh(minted);
      return;
    }
    // The socket closed between the guard above and the send. `onclose` will
    // stop this loop; arming the floor means a live-but-unwritable socket keeps
    // trying rather than silently never renewing again.
    armCredentialRefresh('', CREDENTIAL_REFRESH_FLOOR_MS);
  }

  /**
   * The session is over because its wire is: detach mic routing and release
   * the keep-alive claim — once — so the shared mic tears down iff this was the
   * last holder. The raw code/reason travel in the observation: one report of
   * this fact, not a close notification plus a separately-worded error that
   * could disagree about what happened.
   */
  function endAfterTransportLoss(observation: VoiceCloseObservation): void {
    cancelRedial();
    isListening = false;
    keepsFirstWords = false;
    releaseMicRoute();
    if (micAcquired) {
      micAcquired = false;
      releaseMic();
    }
    notifyCloseOnce(observation);
  }

  function cancelRedial(): void {
    if (redialTimer !== undefined) {
      clearTimeout(redialTimer);
      redialTimer = undefined;
    }
    redialing = false;
    redialAttempt = 0;
  }

  /**
   * NOTHING CAPTURED ACROSS AN OUTAGE IS EVER SENT.
   *
   * `onFrame` already drops every frame while no socket is open, and a new
   * socket transmits nothing until its own posture receipt arrives. What would
   * survive is the pre-roll: up to a second of audio from BEFORE the drop, which
   * a barge on the new socket would ship as the onset of an utterance the
   * operator made to a connection that no longer exists. It is discarded here,
   * with any half-made barge, so a redialled socket starts with no memory.
   */
  function interruptTransport(observation: VoiceCloseObservation): void {
    clearRolling();
    cancelBargeCandidate();
    resetBargeGate();
    voiceSignalMeter.reset();
    if (!redialing) {
      redialing = true;
      redialAttempt = 0;
      // Not `notifyCloseOnce`: that latch belongs to the END of the session,
      // which this is not. `redialing` is what makes it once per outage.
      callbacks.onClose?.({ ...observation, recovery: 'redialling' });
    }
    const delay = REDIAL_DELAYS_MS[redialAttempt];
    if (delay === undefined) {
      endAfterTransportLoss({ ...observation, recovery: 'abandoned' });
      return;
    }
    redialAttempt += 1;
    const handle = setTimeout(() => {
      redialTimer = undefined;
      void redial(observation);
    }, delay);
    // Same law as the credential timer: never hold a non-browser host open.
    (handle as { unref?: () => void })?.unref?.();
    redialTimer = handle;
  }

  async function redial(observation: VoiceCloseObservation): Promise<void> {
    const superseded = () => !isListening || !redialing;
    if (superseded()) return;
    // The conversation is re-resolved for EVERY attempt. One the binding can no
    // longer name is not dialled at all.
    if (!canRedialNow()) {
      endAfterTransportLoss({ ...observation, recovery: 'abandoned' });
      return;
    }
    let token: string;
    try {
      // The credential path every socket opens through — asked for a genuinely
      // new token, because the one this session opened with lives 60 seconds.
      token = await requireVoiceToken(() => options.getToken({ skipCache: true }));
    } catch {
      // A mint that did not answer is an attempt spent, not a sign-out.
      if (!superseded()) interruptTransport(observation);
      return;
    }
    if (superseded()) return;
    const constructedBefore = socketsConstructed;
    try {
      await attachWs(token, 'redial');
    } catch {
      // A socket that was constructed and then failed counts this attempt
      // itself, in its own `onclose`. One that was never constructed — the
      // constructor threw — has no `onclose` to do it, and would otherwise
      // leave this session redialling forever with its mic claim held.
      if (socketsConstructed === constructedBefore && !superseded()) {
        interruptTransport(observation);
      }
      return;
    }
    if (superseded()) return;
    redialing = false;
    redialAttempt = 0;
    sendJson({ event: 'start' });
    callbacks.onTransportRestored?.();
  }

  function attachWs(
    token: string | null,
    dial: 'open' | 'redial' = 'open',
    // The startup attempt this dial serves. A redial serves the attempt that is
    // live when it dials; `stop()` or a newer start retires it (see onopen).
    attempt: number = startAttempt,
  ): Promise<void> {
    return new Promise((resolve, reject) => {
      // The handshake settles EXACTLY ONCE, and independently of who owns `ws`.
      // A close that arrives before this socket was ever installed still has to
      // answer the promise: `stop()` nulls `ws` first, so the ownership guard in
      // `onclose` would otherwise swallow the only signal this attempt gets and
      // `start()` would wait forever on a wire that is already gone.
      let settled = false;
      const settleOpen = () => {
        if (settled) return;
        settled = true;
        resolve();
      };
      const settleFailed = (error: Error) => {
        if (settled) return;
        settled = true;
        reject(error);
      };
      const url = dialUrl(dial);
      if (!url) {
        settleFailed(new Error('No voice address for this conversation.'));
        return;
      }
      dispatchAuthority.resetConnection();
      inferenceSourceIntent.resetConnection();
      // Direct edge dial carries the bearer token on the subprotocol; the proxy
      // path (no token) opens a plain socket and is authenticated server-side.
      connectionProbe.attempt();
      const socket = token
        ? new WebSocket(url, (options.subprotocols ?? voiceSubprotocols)(token))
        : new WebSocket(url);
      socketsConstructed += 1;
      /**
       * This socket came up for an attempt that is gone — the operator ended
       * it, or a newer start superseded it. Installing it would put a live wire
       * (and, through the caller, the microphone) behind an Off the person
       * already pressed, so it is retired where it was built: no control
       * replay, no credential loop, no readiness.
       */
      const retireSupersededSocket = () => {
        if (ws === socket) ws = null;
        try {
          socket.close();
        } catch {}
        settleFailed(new Error('Voice session start was superseded'));
      };
      ws = socket;
      socket.onopen = () => {
        if (attempt !== startAttempt) return retireSupersededSocket();
        connectionProbe.open();
        // Re-assert the operator's selected control state the instant the
        // socket is live. A dispatch/permission mode set at session-build time
        // (before this socket existed) was dropped by sendJson; without this
        // replay the engine keeps its auto default and Push to Talk silently degrades
        // to conversation-mode (VAD-silence) dispatch. Desired state is the
        // source of truth; the engine is a per-connection derivative.
        flushControlState();
        // No posture handshake on this wire ⇒ the desired posture is confirmed
        // here, at open, exactly as an acknowledging engine would confirm it.
        if (!capabilities.acknowledgesDispatch) {
          confirmDispatchPosture(dispatchAuthority.desired());
        }
        // The credential this socket opened with is already ticking. Arm the
        // renewal from its own expiry the moment the socket is live, and
        // subscribe the wakes — a timer alone has already been measured
        // sleeping through this exact token's expiry for 22.5 minutes.
        if (token) {
          credentialLost = false;
          lastCredential = token;
          armCredentialRefresh(token);
          const wake = options.credentialWake ?? browserCredentialWakeSource();
          credentialWakeOff = wake.listen((eventType) => {
            if (!shouldRenewOnWake(eventType, wake.hidden())) return;
            renewOnWake();
          });
        }
        settleOpen();
      };
      socket.onerror = () => {
        if (socket.readyState === WebSocket.CONNECTING) connectionProbe.failed();
        // A6 correction: this is transport evidence, not a session failure.
        // The WebSocket spec guarantees a `close` event immediately follows
        // an `error` event, so `onclose` below is where the raw code/reason
        // actually live and where this correctly becomes transport posture
        // rather than a lifecycle verdict. Calling `onError` here was a
        // second, competing entrance to the same failure this A6 slice
        // closed at `onclose`: an abnormal drop commonly emits `error`
        // immediately before `close`, so the same flap `onclose` correctly
        // classifies as transport uncertainty could still have reached a
        // binding's ordinary failure path first.
        //
        // `reject` still matters and stays: while the CONNECTING handshake is
        // in flight, this is the only signal `attachWs`'s promise gets, and
        // `start()` rethrows it to a caller that DOES treat "could not open a
        // voice session at all" as a genuine failure (`startListening`'s own
        // catch, in the door). Once the socket is open, `reject` on an
        // already-settled promise is inert — correctly, since by then only
        // `onclose` gets to speak.
        settleAllFlushReceipts(false);
        reject(new Error('WebSocket error'));
      };
      socket.onclose = (event: CloseEvent) => {
        // Answer the handshake first, whoever owns `ws` now: a socket that
        // closed before it was installed is this attempt's only signal.
        settleFailed(new Error('WebSocket closed before it was established'));
        // stop() clears `ws` before the browser finishes its close handshake.
        // A later start may already own a fresh socket by then; the old close
        // must never tear down that replacement session.
        if (ws !== socket) return;
        connectionProbe.close({ deliberate: false, code: event.code, was_clean: event.wasClean, buffered_bytes: socket.bufferedAmount });
        ws = null;
        // No socket, nothing to re-authorize. A pending mint would otherwise
        // outlive the conversation it belonged to.
        stopCredentialRefresh();
        dropFirstWords();
        settleCaptureReady(false);
        settleAllFlushReceipts(false);
        dispatchAuthority.resetConnection();
        inferenceSourceIntent.resetConnection();
        // A SOCKET CLOSE IS A TRANSPORT EVENT, NOT A PLAYBACK COMMAND.
        //
        // It used to call `stopPlaybackForThisConversation(false)`, which drained
        // and deleted this conversation's decoded audio — so an ordinary
        // navigation, a session rebind, or any of the 73 teardowns this door
        // performed on 2026-08-16 silently discarded speech the operator had not
        // heard yet. Whatever is already decoded stays playable; the engine's own
        // detach path makes the same separation, and the durable artifact behind
        // it survives regardless.
        //
        // Transfers this socket left mid-flight WILL never complete, so those are
        // forgotten — bounded cleanup, not a playback decision.
        for (const id of openTransfers) mediaAssembler.abandon(id);
        openTransfers.clear();
        noteTransportDetached(getPlaybackKey());
        // An unexpected drop like a Babel restart or a keepalive timeout. (A
        // deliberate stop() already nulled `ws` above and notified
        // synchronously; this handler never reaches a close IT caused — see
        // the guard at the top.)
        const observation: VoiceCloseObservation = {
          deliberate: false,
          code: event.code,
          reason: event.reason || undefined,
        };
        // The wire dropped; the SESSION did not end. The microphone claim and
        // the route lease both stand, so who may hear the operator remains the
        // runtime's decision throughout: a selection that moves during the
        // outage releases this lease exactly as it would on a live socket, and
        // the redialled socket then hears nothing.
        if (
          canRedialNow()
          && isListening
          && !credentialLost
          && !DELIBERATE_PEER_CLOSES.has(event.code)
        ) {
          interruptTransport(observation);
          return;
        }
        endAfterTransportLoss(redialing ? { ...observation, recovery: 'abandoned' } : observation);
      };
      socket.onmessage = (event: MessageEvent) => {
        if (ws === socket) connectionProbe.received(false);
        const payload = parseVoiceInboundMessage(event.data, (diagnostic) => {
          if (diagnostic.stage === 'parse_failure') {
            mediaAssembler.noteParseFailure(diagnostic.messageBytes);
          }
        });
        if (!payload) return;
        if (ws === socket) connectionProbe.received();
        void handleInboundPayload(payload);
      };

      async function handleInboundPayload(payload: Record<string, unknown>) {
        const translated = wire?.decodeInbound ? wire.decodeInbound(payload) : payload;
        if (!translated) return;
        const inbound = decodeVoiceInboundEvent(translated);
        switch (inbound.event) {
          case 'text': {
            // A transcript event is a TRANSCRIPT event. It used to double as the
            // only reliable release for playback suppression, which quietly made
            // "can this conversation be heard" a function of whether the engine
            // happened to echo an operator utterance — and it does not echo one
            // for a typed turn. Playback state is not read from prose any more.
            callbacks.onText?.(inbound.role, inbound.text, inbound.complete, { correlationKey: inbound.correlationKey, turnId: inbound.turnId });
            break;
          }
          case 'state': {
            callbacks.onState?.(inbound.state as VoiceLiveState);
            // Witness WHICH runtime process served this conversation. The next
            // connect hands it back as `prior_incarnation`; a differing pair is
            // how the engine learns it restarted underneath us and writes the
            // one durable notice instead of leaving a truncated answer
            // unexplained.
            if (inbound.incarnation) {
              rememberIncarnation(conversationId, inbound.incarnation);
            }
            if (inbound.voiceId) {
              voiceIdGateSignal.observe(inbound.voiceId satisfies VoiceIdGateState);
            }
            break;
          }
          case 'progress': {
            callbacks.onProgress?.(inbound.text);
            break;
          }
          case 'hermes': {
            callbacks.onEnvelopeEvent?.(inbound.data);
            break;
          }
          // Media is ADMITTED, never gated. Whether it is audible is the one
          // authority's decision, made at schedule time from state the operator
          // can see and change — not a boolean latched here at arrival. A
          // segment admitted while a stop is in force lands as `stopped`:
          // silent, visible, and replayable.
          case 'media': {
            if (inbound.audio) {
              await enqueuePlayable(inbound.audio, false, undefined, inbound.speech);
            }
            break;
          }
          case 'media_start':
            if (inbound.id) {
              openTransfers.add(inbound.id);
              mediaAssembler.start(inbound.id, inbound.mime, inbound.chunks);
            }
            break;
          case 'media_chunk':
            if (inbound.id && inbound.audio) {
              mediaAssembler.append(inbound.id, inbound.index, inbound.audio);
            }
            break;
          case 'media_end': {
            if (!inbound.id) break;
            openTransfers.delete(inbound.id);
            const assembled = mediaAssembler.finish(inbound.id, inbound.mime, inbound.chunks);
            if (!assembled) {
              // A transfer this session deliberately abandoned (a stop landed
              // mid-flight) is not a fault; only a genuinely incomplete one is.
              callbacks.onError?.('Voice audio arrived incomplete and could not be played.');
              break;
            }
            await enqueuePlayable(assembled.audio, true, undefined, inbound.speech);
            break;
          }
          case 'output_end': {
            outputEndPending = true;
            completeOutputWhenPlaybackIsReady();
            callbacks.onOutputEnd?.();
            break;
          }
          case 'turn_settled': {
            if (inbound.turnId && inbound.messageId) settleTurn(getPlaybackKey(), inbound.turnId, inbound.messageId);
            break;
          }
          case 'stop': {
            if (inbound.target === 'playback') stopPlaybackForThisConversation(false);
            break;
          }
          case 'speech_start': {
            // The engine's speech verdict — Silero, pVAD-gated when Voice ID
            // is enrolled. Only meaningful here as a barge CONFIRM; ordinary
            // utterance onsets (no candidate pending) need no client action.
            if (bargeCandidate) confirmBarge();
            else talkOverUnheld();
            break;
          }
          case 'dispatch_state': {
            confirmDispatchPosture(inbound.mode);
            break;
          }
          case 'flush_complete': {
            settleFlushReceipt(inbound.id, true);
            break;
          }
          case 'voice_id': {
            callbacks.onVoiceId?.({
              enrolled: inbound.enrolled,
              active: inbound.active,
              strategy: inbound.strategy,
              encoder: inbound.encoder,
              enrolling: inbound.enrolling,
              error: inbound.error,
              setup: inbound.setup,
              asked: inbound.asked,
              heard: inbound.heard,
              unrecognised: inbound.unrecognised,
            });
            break;
          }
          case 'credential_accepted': {
            connectionProbe.credential('credential_accepted');
            // The engine re-verified this person and realm and swapped the
            // socket's bearer. The next mint is already armed from that token.
            return;
          }
          case 'credential_rejected': {
            connectionProbe.credential('credential_rejected');
            // NEVER silent, and never a continue-anyway. A verdict about the
            // credential is reported as authentication loss and stops the loop;
            // an authority that merely failed to answer is transient, so the
            // conversation keeps trying rather than ending over a blip.
            if (!isDefinitiveCredentialRefusal(inbound.code)) {
              armCredentialRefresh('', CREDENTIAL_REFRESH_FLOOR_MS);
              return;
            }
            stopCredentialRefresh();
            // Only a verdict about the PERSON is reported. A socket that simply
            // holds no renewable identity (the proxy lane, authenticated
            // server-side) is not a sign-in problem, and saying so would invent
            // one on a session that is working.
            if (isAuthenticationLoss(inbound.code)) {
              // STOP ACCEPTING VOICE, not just stop renewing. Reporting alone
              // left the mic routed into a socket that can no longer complete a
              // turn: the door's `onError` displays the message and nothing
              // else, so the operator kept speaking into a connection whose
              // every turn would refuse. Discard the pending capture and yield
              // the mic; the latch stops a later `attachMic` re-opening the
              // same hole.
              //
              // The TRANSPORT is deliberately left alone — no close, no
              // `deliberate` stop. A reply already in flight can still land and
              // play, and an authority verdict is not the person ending their
              // conversation.
              credentialLost = true;
              abortMic();
              callbacks.onError?.(VOICE_CREDENTIAL_LOST);
            }
            return;
          }
          case 'pipeline_fault': {
            callbacks.onError?.(inbound.detail);
            break;
          }
        }
      }
    });
  }

  // ONE path onto the audible floor for every playable response chunk,
  // whether it arrived on this session's own wire or out-of-band from the
  // conversation's reply stream. Suppression, focus and voicing attribution
  // apply identically in both cases.
  async function enqueuePlayable(
    audio: string,
    terminal: boolean,
    voicingId: string | undefined,
    speech?: SpeechIdentity,
  ): Promise<boolean> {
    const focused = callbacks.isFocused?.() ?? false;
    pendingPlaybackEnqueues += 1;
    try {
      const queued = await enqueueConversationAudio(
        getPlaybackKey(),
        audio,
        focused,
        terminal,
        voicingId,
        // The durable identity the engine named, carried through unchanged. It
        // is what stops this live segment and the same segment recovered later
        // from a cursor being played twice.
        speech,
      );
      if (!queued) callbacks.onError?.('Voice audio arrived but could not be played.');
      return queued;
    } finally {
      pendingPlaybackEnqueues -= 1;
      completeOutputWhenPlaybackIsReady();
    }
  }

  /** Response audio delivered outside this session's wire (a conversation
   *  whose replies stream elsewhere), attributed to the voice it carries.
   *
   *  Admitted unconditionally, like wire media: it used to be dropped outright
   *  while a suppression was unresolved, so one conversation's reply could vanish
   *  because of a Stop pressed in another one minutes earlier. */
  async function deliverAudio(
    audio: string,
    voicingId: string,
    identity?: SpeechIdentity,
  ): Promise<boolean> {
    return enqueuePlayable(audio, false, voicingId, identity);
  }

  async function start(opts: AudioSessionStartOptions): Promise<void> {
    if (isListening) return;
    // Already opening: join that attempt rather than starting a second one.
    if (startInFlight) return startInFlight;
    const run = beginStart(opts, ++startAttempt).finally(() => {
      if (startInFlight === run) startInFlight = null;
    });
    startInFlight = run;
    return run;
  }

  async function beginStart(opts: AudioSessionStartOptions, attempt: number): Promise<void> {
    /** Is this still the attempt the operator asked for? A `stop()` — or a
     *  newer start after one — invalidates it the instant it happens. */
    const current = () => attempt === startAttempt;
    // THIS attempt's own microphone claim, held apart from the session's
    // `micAcquired` until the attempt actually wins. A superseded attempt may
    // then give back only the claim it took, never the one a successor holds.
    let attemptHoldsMic = false;
    const releaseAttemptMic = () => {
      if (current() && keepsFirstWords) {
        keepsFirstWords = false;
        releaseMicRoute();
      }
      if (!attemptHoldsMic) return;
      attemptHoldsMic = false;
      releaseMic();
    };

    dispatchAuthority.select(dispatchModeForVoiceMode(opts.voiceMode));
    closeNotified = false;
    // Ensure the floor arbiter's AudioContext is alive while we have a
    // user-gesture context (Start Listening is the gesture). Subsequent
    // TTS chunks need this to decode + play.
    ensureFloorAudioContext();

    // Claim the shared mic — boots the hardware on the first session, reused
    // (no second getUserMedia prompt) by every concurrent session after.
    try {
      await acquireMic({ inputDeviceId: opts.inputDeviceId, speechPipeline });
      attemptHoldsMic = true;
      // The mic now holds the audio route: playback must be a context made after it (see renewAudioContext).
      renewFloorAudioContext();
    } catch (err) {
      callbacks.onError?.(
        `Microphone setup failed: ${describeError(
          err,
          'Permission, browser support, or an input device may be missing.'
        )}`
      );
      throw err;
    }
    // Ended while the hardware was being acquired. `stop()` could not release a
    // claim that did not exist when it ran, so the attempt hands it back itself
    // — otherwise the microphone stays open, with nothing left holding it.
    if (!current()) {
      releaseAttemptMic();
      return;
    }

    keepsFirstWords = opts.keepFirstWords !== undefined;
    if (opts.keepFirstWords?.()) hearFirstWords();

    let token: string;
    try {
      token = await requireVoiceToken(options.getToken);
    } catch (err) {
      callbacks.onError?.(VOICE_SESSION_ERROR);
      releaseAttemptMic();
      throw err;
    }
    if (!current()) {
      releaseAttemptMic();
      return;
    }

    try {
      await attachWs(token, 'open', attempt);
    } catch (err) {
      releaseAttemptMic();
      // A socket that failed because the attempt was retired is not a failure
      // to report: the person ended it. Only a live attempt raises.
      if (!current()) return;
      throw err;
    }
    if (!current()) {
      // The handshake completed as the attempt was superseded. `attachWs`
      // refuses to install a stale socket, but close this one if it slipped
      // through the same tick, and give the microphone claim back.
      releaseAttemptMic();
      const opened = ws;
      if (opened) {
        ws = null;
        stopCredentialRefresh();
        try {
          opened.close();
        } catch {}
      }
      return;
    }

    // Sink-id routing for output is handled by the floor arbiter's
    // AudioContext, not the mic context — `opts.outputDeviceId` would
    // need plumbing into the arbiter to take effect there. For now, the
    // operator's system default output is used. (Future: per-endpoint
    // sink-id on the arbiter when multi-session voice ships.)
    void opts.outputDeviceId;

    // The attempt won: its microphone claim becomes the session's, and only
    // now may the session report itself live.
    attemptHoldsMic = false;
    micAcquired = true;
    isListening = true;
    // Note: we do NOT route the mic here. The session is now live (WS open,
    // ready to receive TTS), but it only captures the operator's voice once
    // it's the speak-target — the VM calls attachMic() for that. This is
    // what lets a backgrounded session stay open without hearing the operator.
    sendJson({ event: 'start' });
    floorNotesOff?.();
    floorNotesOff = subscribePlaybackObservers({
      onFloorChange: (key) => { if (key !== null && key === getPlaybackKey()) noteTalkOver({ at: 'floor' }); },
      onQueueChange: () => {},
      onOutputTurnChange: () => {},
    });
  }

  function stop(): void {
    // Retire any startup still in flight FIRST, and unconditionally. During the
    // pending stages there is not yet a socket or a listening session for the
    // guard below to find, which is exactly when an un-invalidated attempt goes
    // on to open the microphone and a wire behind the person's Off. Clearing
    // the in-flight handle also means the NEXT start begins a fresh attempt
    // rather than joining the one just cancelled.
    startAttempt += 1;
    startInFlight = null;
    if (keepsFirstWords) {
      keepsFirstWords = false;
      if (!isListening) releaseMicRoute();
    }
    if (!isListening && !ws) return;
    isListening = false;
    // A person asked for silence: no redial stays scheduled, and one that is
    // mid-mint or mid-handshake finds `isListening` false and does nothing.
    cancelRedial();
    stopCredentialRefresh();
    // Ending a session is cancellation, not a Push-to-Talk release gesture.
    // Discard any pending capture; only detachMic() may commit a flush.
    abortMic();
    settleAllFlushReceipts(false);
    if (micAcquired) {
      micAcquired = false;
      releaseMic();
    }
    // Ending the SESSION does end this conversation's sound — a person closing
    // voice expects silence — but it still destroys nothing: the segments stay
    // in the ledger, replayable, and their durable artifacts are untouched.
    stopPlaybackForThisConversation(false);
    if (ws) {
      try {
        sendJson({ event: 'stop' });
        ws.close();
      } catch {}
      ws = null;
    }
    // WebSocket close handshakes can be delayed by buffered audio. The VM must
    // leave listening state immediately when the operator ends the session.
    // This IS the one place that knows a person asked for silence — say so,
    // once, rather than making a binding infer it from a code or a race.
    connectionProbe.close({ deliberate: true });
    notifyCloseOnce({ deliberate: true });
  }

  function interrupt(): void {
    // This is the local Stop-audio control — a PERSON pressed it. It discards
    // only rendered speech; reasoning cancellation stays on the explicit
    // session-cancel rail.
    stopPlaybackForThisConversation(true, 'operator');
  }

  // Become the speak-target: route the shared mic to this session. The
  // operator's voice now streams to THIS conversation. Idempotent.
  function attachMic(): Promise<boolean> {
    // A latched authentication verdict outranks the gesture: this session
    // cannot complete a turn, so routing the mic into it would only capture
    // speech that is guaranteed to be refused.
    if (!isListening) hearFirstWords(); // still opening: the posture or the focus came back, and is heard from here
    if (!isListening || credentialLost) return Promise.resolve(false);
    clearRolling();
    resetBargeGate();
    const kept = firstWords;
    releaseMicRoute();
    // A Push-to-Talk press is the person taking the floor: the reply sounding in
    // this conversation stops now, not after a barge verdict over their words.
    if (dispatchAuthority.desired() === 'release' && isFloorHolder(getPlaybackKey())) {
      stopPlaybackForThisConversation(true, 'barge');
    }
    micTargetLease = claimMicTarget(getPlaybackKey(), onFrame);
    if (keepsFirstWords && dispatchAuthority.desired() !== 'release') {
      firstWords = kept ?? [];
      firstWordsDue = true;
    }
    if (!dispatchAuthority.canTransmit()) return awaitCaptureReady();
    sendFirstWords();
    return Promise.resolve(true);
  }

  // Commit the current capture and yield the mic without ending the session.
  // The WebSocket stays open and the conversation keeps reasoning + can still speak
  // (its TTS queues on the floor and plays when the operator returns to it).
  // Navigation handoffs use abortMic so changing focus never creates a turn.
  function detachMic(): Promise<boolean> {
    const flushId = `flush-${++flushSequence}`;
    const receipt = capabilities.acknowledgesDispatch && ws && ws.readyState === WebSocket.OPEN
      ? awaitFlushReceipt(flushId)
      : null;
    const flushed = sendJson({ event: 'flush', id: flushId });
    recordPushToTalkEvent('flush', {});
    releaseMicRoute();
    // A pending candidate dies with the mic route — playback swells back.
    cancelBargeCandidate('mic-off');
    resetBargeGate();
    // A wire that receipts nothing cannot be waited on: the commit is exactly
    // "the flush left on an open socket". Waiting anyway would hang the
    // release gesture for the whole receipt timeout on every single hold.
    return receipt ?? Promise.resolve(flushed);
  }

  // Discard, never dispatch. A cancelled Push-to-Talk hold or navigation handoff
  // must leave nothing behind for another hold/session to inherit — the
  // engine clears buffered audio, partial transcript, and pending VAD segment
  // instead of finalizing them.
  function abortMic(): void {
    sendJson({ event: 'discard' });
    recordPushToTalkEvent('discard', {});
    releaseMicRoute();
    cancelBargeCandidate('mic-off');
    resetBargeGate();
  }

  function setMicMuted(muted: boolean): void {
    // Mic mute is a property of the shared mic, not this session — one mic,
    // so muting silences the operator to every listening conversation at once.
    setMicBusMuted(muted);
    if (muted) voiceSignalMeter.reset();
    if (muted && firstWords) firstWords = [];
  }

  function setOutputMuted(muted: boolean): void {
    setEndpointOutputMuted(getPlaybackKey(), muted);
  }

  let replyMuted = false;
  function setReplyMuted(muted: boolean): void {
    if (replyMuted === muted) return;
    replyMuted = muted;
    if (muted) stopPlaybackForThisConversation(false);
    if (capabilities.controlFrames) sendJson({ event: 'output_mute', muted });
  }

  function sendText(text: string, images?: string[], correlationKey?: string): boolean {
    if (!isListening || !capabilities.typedTurns) return false;
    return sendJson({
      event: 'text_input',
      text,
      // Omitted entirely when there is nothing attached, so the common typed
      // turn stays byte-identical to the event the engine already handled.
      ...(images && images.length > 0 ? { images } : {}),
      // The surface's idempotency key for the gesture that produced this. Not
      // identity and not an address: the engine echoes it on the admission
      // receipt so the surface can retire THAT pending send. Omitted when the
      // caller keeps none.
      ...(correlationKey ? { correlationKey } : {}),
    });
  }

  function setDispatchManual(manual: boolean): void {
    setVoiceMode(manual ? 'dictation' : 'conversation');
  }

  function setDispatchOnFlush(onFlush: boolean): void {
    setVoiceMode(onFlush ? 'push-to-talk' : 'conversation');
  }

  function setVoiceMode(mode: VoiceMode): void {
    const next = dispatchModeForVoiceMode(mode);
    if (!dispatchAuthority.select(next)) return;
    if (firstWords) firstWords = next === 'release' ? null : []; // said in another posture
    if (capabilities.controlFrames) sendJson({ event: 'dispatch', mode: next });
    // Selecting a posture clears the previous acknowledgement. On a wire with
    // no handshake, re-confirm here or capture never transmits again.
    if (!capabilities.acknowledgesDispatch) confirmDispatchPosture(next);
  }

  let permissionMode: string | null = null;
  function setPermissionMode(mode: string): void {
    if (!capabilities.controlFrames) return;
    if (permissionMode === mode) return;
    permissionMode = mode;
    sendJson({ event: 'permission', mode });
  }

  function setInferenceSourceIntent(source: InferenceSourceChoice | null): void {
    if (!capabilities.controlFrames) return;
    if (!inferenceSourceIntent.select(source)) return;
    const frame = inferenceSourceIntent.frame();
    if (frame) sendJson(frame);
  }

  // This tab's currently-held workspace resources. Mutable connection state,
  // replayed on reconnect — the engine resets its observation to empty on each
  // new socket, so the tab must re-assert what it holds regardless of when the
  // holdings changed.
  let origin: Record<string, unknown> | undefined;
  function setOperatorOrigin(next: Record<string, unknown> | undefined): void {
    if (!capabilities.controlFrames) return;
    if (JSON.stringify(origin) === JSON.stringify(next)) return;
    origin = next;
    sendJson({ event: "operator_origin", origin });
  }
  let workspaceResources: readonly string[] = [];
  function setWorkspaceResources(resources: readonly string[]): void {
    if (!capabilities.controlFrames) return;
    const next = resources.filter((r) => r && r.trim().length > 0);
    const same =
      next.length === workspaceResources.length &&
      next.every((r, i) => r === workspaceResources[i]);
    if (same) return;
    workspaceResources = next;
    sendJson({ event: 'workspace', resources: next });
  }

  // Replay the desired one-shot control state to the engine on every socket
  // (re)open. The engine resets to its auto default on each new connection, so
  // the mode the operator selected must be re-asserted regardless of WHEN it
  // was set — before or after the socket came up. The per-setter `if (=== next)
  // return` guards stay correct because open always re-sends the current intent.
  function flushControlState(): void {
    // A wire with no control lane has no state to replay: the posture it runs
    // is the one it was born with, and every verb below would be dropped.
    if (!capabilities.controlFrames) return;
    if (origin) sendJson({ event: "operator_origin", origin });
    const dispatchMode = dispatchAuthority.desired();
    sendJson({ event: 'dispatch', mode: dispatchMode });
    recordPushToTalkEvent('socket_replay', { mode: dispatchMode });
    if (permissionMode !== null) sendJson({ event: 'permission', mode: permissionMode });
    if (replyMuted) sendJson({ event: 'output_mute', muted: true });
    // No model/effort replay: the socket holds none (2026-09-02).
    const sourceFrame = inferenceSourceIntent.replayFrame();
    if (sourceFrame) sendJson(sourceFrame);
    // The tab's held resources are connection state like any other posture: a
    // reconnect mid-conversation must not silently drop what the tab reaches.
    if (workspaceResources.length > 0) {
      sendJson({ event: 'workspace', resources: workspaceResources });
    }
  }

  // Speaker enrollment rides the control lane; a wire without one never sends
  // a verb the service could not answer.
  const enroll = (event: string) => {
    if (capabilities.controlFrames) sendJson({ event });
  };
  const enrollStart = () => enroll('enroll_start');
  const enrollFinish = () => enroll('enroll_finish');
  const enrollCancel = () => enroll('enroll_cancel');
  const enrollClear = () => enroll('enroll_clear');

  return {
    capabilities,
    voiceSignal: voiceSignalMeter.port,
    voiceIdGate: voiceIdGateSignal.port,
    start,
    stop,
    interrupt,
    deliverAudio,
    attachMic,
    detachMic,
    abortMic,
    setMicMuted,
    setOutputMuted,
    setReplyMuted,
    sendText,
    setVoiceMode,
    setDispatchManual,
    setDispatchOnFlush,
    setPermissionMode,
    setInferenceSourceIntent,
    setWorkspaceResources,
    setOperatorOrigin,
    enrollStart,
    enrollFinish,
    enrollCancel,
    enrollClear,
  };
}
