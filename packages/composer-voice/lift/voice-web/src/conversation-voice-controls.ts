'use client';

/**
 * The neutral conversation control plane (ADR-0109 §4) — ONE body of code
 * holding the operator's voice posture for every selected conversation of
 * every web door, whatever shape of conversation is selected.
 *
 * The ownership half lives in `conversation-runtime.ts` (who may hear the
 * operator). This is the posture half: WHAT the operator's voice does once it
 * is heard. Both are singular by construction, and the surfaces above them
 * hold product state and render — never policy.
 *
 * It owns, once:
 *
 *   * the named voice mode and its live-session transition (the previous
 *     posture's buffered speech is discarded, never inherited, and the route
 *     returns only where the posture and the ownership guard both allow it);
 *   * the Push-to-Talk hold — the route gate every attach path asks, the
 *     hold-to-open gesture, and the three exits (commit flushes, abort
 *     discards, an unheld exit is idempotent);
 *   * **the boundary between recognized speech and a committed utterance**
 *     (see `utterance-transaction.ts`) — nothing above this module may turn
 *     recognized text into a turn. Callers REPORT segments through
 *     {@link ConversationVoiceControls.observeSpeech} and are told what those
 *     segments became: display, a caption, and at most one committed
 *     utterance. A displayed mode therefore means the same thing on every
 *     wire, which it did not when a view model could dispatch a finalized
 *     transcript that the posture was supposed to be withholding;
 *   * the control values a wire can carry (permission posture, model intent)
 *     and the single-owner precondition of speaker enrollment.
 *
 * Plurality is CONFIGURATION, never a branch. A conversation of any shape
 * constructs this with its wire; the capability facts on that wire decide
 * which postures are honestly offerable, and everything else is identical
 * code. There is no place here to ask what kind of conversation this is,
 * because the answer could never change what happens next.
 */

import type { AudioSession, VoiceMode } from './conversation-session.ts';
import type { InferenceSourceChoice } from './voice-inference-source-intent.ts';
import { createVoiceModeAuthority } from './voice-mode-authority.ts';
import {
  createUtteranceTransaction,
  type CommitMechanic,
  type CommittedUtterance,
} from './utterance-transaction.ts';
import {
  wireCapabilities,
  type VoiceWireAdapter,
  type VoiceWireCapabilities,
} from './wire-capabilities.ts';

export type { CommitMechanic, CommittedUtterance } from './utterance-transaction.ts';

/**
 * Who realizes the reasoning turn once the boundary is crossed — a typed fact
 * about the wire, never a branch about the conversation.
 *
 * A service that paces its own turns performs the dispatch itself (this side's
 * flush is what releases it), so the commit here is an ATTESTATION of that
 * dispatch. A service that only recognizes speech leaves the turn to this
 * side. Either way the transaction, its timing and its exactly-once guarantee
 * are identical code; only the consequence of a commit differs.
 */
export function commitMechanicFor(capabilities: VoiceWireCapabilities): CommitMechanic {
  return capabilities.enginePacedTurns ? 'remote' : 'local';
}

/** Every named posture, in the order a control surface presents them. */
export const VOICE_MODES = Object.freeze([
  'conversation',
  'push-to-talk',
  'dictation',
] as const) satisfies readonly VoiceMode[];

const CONVERSATION_ONLY = Object.freeze(['conversation'] as const) satisfies readonly VoiceMode[];

/**
 * The postures a wire can honestly carry.
 *
 * `conversation` is unconditional — speech in, reply out, which every wire
 * does by simply existing. The other two both mean "an accepted utterance
 * does NOT become a turn yet", and that is only real when somebody can
 * enforce it: either the service can be told (a control lane), or the service
 * never dispatches a turn on its own, so the caller already decides. Where
 * neither holds, offering them would be a button that lies, so this list
 * mechanically stops naming them.
 */
export function conversationVoiceModes(
  capabilities: VoiceWireCapabilities,
): readonly VoiceMode[] {
  const postureIsEnforceable = capabilities.controlFrames || !capabilities.enginePacedTurns;
  return postureIsEnforceable ? VOICE_MODES : CONVERSATION_ONLY;
}

/** The conversation-scoped control values a wire may carry. */
export type ConversationControlValues = Readonly<{
  /** Applied to turns on this socket without rewriting persisted identity. */
  permissionMode?: string | null;
  // No `modelIntent` / `effortIntent` (2026-09-02): the one current inference
  // choice is read by the engine per action; no socket carries one.
  /** The explicit per-action custody; null hands it back to the router. */
  inferenceSourceIntent?: InferenceSourceChoice | null;
}>;

export type ConversationVoiceControlsOptions = Readonly<{
  /** This conversation's wire. Absent ⇒ the unconstrained protocol. */
  wire?: VoiceWireAdapter | null;
  initialVoiceMode?: VoiceMode;
  /** The live session currently holding this conversation's capture, or null.
   *  Resolved at call time, so one control plane serves a session that is
   *  still connecting, one already open, and its replacement. */
  session: () => AudioSession | null;
  /** True while capture is live for this conversation. */
  live: () => boolean;
  /** False while something outside the posture forbids the route — ownership
   *  or audio focus. Defaults to permitted. */
  routable?: () => boolean;
  /** Open capture in the SAME gesture as a hold, when nothing is live yet. */
  openCapture?: () => boolean | Promise<boolean>;
  /** End live capture. Speaker enrollment needs exactly one owner of the one
   *  microphone before it may run. */
  endCapture?: () => void;
  /** The posture actually in force, for a surface that renders it. */
  onVoiceMode?: (mode: VoiceMode) => void;
  /**
   * Recognized operator speech, for DISPLAY only. A surface shows it as
   * in-progress words; it is not permission to do anything else with them.
   */
  onSegment?: (
    segment: Readonly<{ text: string; final: boolean }>,
    scope?: unknown,
  ) => void;
  /**
   * The boundary crossed: this utterance is now a committed turn, exactly
   * once. A conversation shape may choose the DESTINATION here — an ordinary
   * conversation records what its service already dispatched, a group
   * conversation hands it to group orchestration — and nothing else.
   */
  onCommit?: (utterance: CommittedUtterance, scope?: unknown) => void;
  /** The live caption, or null when there is nothing being captioned. */
  onCaptionPreview?: (text: string | null, scope?: unknown) => void;
  /** A finalized caption. The id is monotonic so a composer appends each one
   *  exactly once, however many times it re-renders. */
  onCaptionFinal?: (
    final: Readonly<{ id: number; text: string }>,
    scope?: unknown,
  ) => void;
}>;

export type ConversationVoiceControls = Readonly<{
  /** What this conversation's wire can express, resolved. */
  capabilities: VoiceWireCapabilities;
  /** The postures this conversation can honestly offer. */
  voiceModes: readonly VoiceMode[];
  voiceMode: () => VoiceMode;
  /** Select a posture. A posture this wire cannot honestly carry is refused
   *  here — the one place — rather than half-applied by a caller. */
  setVoiceMode: (mode: VoiceMode) => void;
  /** Bind a session to the posture, so every warm socket runs the displayed
   *  one. The returned function unbinds it. */
  registerSession: (session: AudioSession) => () => void;
  /** The route gate every attach path asks: in Push to Talk nothing may
   *  attach the microphone unless the operator is holding. */
  micAttachAllowed: () => boolean;
  isHeld: () => boolean;
  /** Begin a hold. Opens capture in the same gesture when nothing is live. */
  holdStart: () => boolean | Promise<boolean>;
  /** An intentional release: flush, so the captured speech is committed. */
  holdCommit: () => boolean | Promise<boolean>;
  /** Any other exit: discard, so nothing leaks into the next hold. */
  holdAbort: () => void;
  /** Who realizes the reasoning turn for this conversation's commits. */
  commitMechanic: CommitMechanic;
  /**
   * Report one recognized operator segment. This is the ONLY way recognized
   * speech enters the system: the caller states what was heard, and this
   * module alone decides what it became.
   *
   * `scope` is opaque and handed straight back on the resulting callbacks, so
   * a door can bind a segment to whatever it keyed the report by without this
   * module learning anything about it.
   */
  observeSpeech: (text: string, final: boolean, scope?: unknown) => void;
  /** Apply the control values this wire can carry to one session. */
  applyControls: (session: AudioSession, values: ConversationControlValues) => void;
  /** The single-owner precondition of speaker enrollment. */
  prepareForEnrollment: () => void;
  /** Capture ended: drop the transient hold and caption. The posture is
   *  sticky and deliberately survives. */
  reset: () => void;
}>;

export function createConversationVoiceControls(
  options: ConversationVoiceControlsOptions,
): ConversationVoiceControls {
  const capabilities = wireCapabilities(options.wire);
  const voiceModes = conversationVoiceModes(capabilities);
  const supports = (mode: VoiceMode) => voiceModes.includes(mode);
  const authority = createVoiceModeAuthority(
    options.initialVoiceMode && supports(options.initialVoiceMode)
      ? options.initialVoiceMode
      : 'conversation',
  );
  const routable = () => options.routable?.() ?? true;
  const commitMechanic = commitMechanicFor(capabilities);
  const transaction = createUtteranceTransaction(commitMechanic);

  let held = false;
  let captionSequence = 0;
  /** Whatever the last report was keyed by, so a commit settled by a release
   *  (rather than by a segment) is still handed back with its context. */
  let lastScope: unknown;

  function previewCaption(text: string | null): void {
    options.onCaptionPreview?.(text, lastScope);
  }

  function publish(committed: CommittedUtterance | null): void {
    if (!committed) return;
    options.onCommit?.(committed, lastScope);
  }

  return {
    capabilities,
    voiceModes,
    voiceMode: () => authority.desired(),

    setVoiceMode(mode) {
      if (!supports(mode)) return;
      if (authority.desired() === mode) return;
      // The displayed choice is the one authority: revoke every warm socket's
      // prior posture synchronously. Each socket independently blocks media
      // until its own posture acknowledgement arrives.
      authority.select(mode);
      previewCaption(null);
      held = false;
      // A posture boundary closes the open transaction for the same reason it
      // discards the capture behind it: the operator changed instruments
      // mid-sentence, and half a sentence is not a turn. The engine drops its
      // own accumulation on the discard below; this keeps the two in step.
      transaction.abort();
      options.onVoiceMode?.(mode);
      if (!options.live()) return;
      const session = options.session();
      if (!session) return;
      // A posture boundary never inherits buffered speech from the previous
      // one. Discard is non-committing; the route stays fail-closed until the
      // new posture is acknowledged.
      session.abortMic();
      if (mode !== 'push-to-talk' && routable()) void session.attachMic();
    },

    registerSession: (session) => authority.register(session),

    micAttachAllowed: () => authority.desired() !== 'push-to-talk' || held,
    isHeld: () => held,

    holdStart() {
      if (authority.desired() !== 'push-to-talk' || held) return false;
      transaction.begin();
      held = true;
      if (options.live()) {
        const session = options.session();
        if (!session) {
          held = false;
          return false;
        }
        return session.attachMic();
      }
      const open = options.openCapture;
      if (!open) {
        held = false;
        return false;
      }
      // Hold-to-open: nothing is live, so open in the SAME gesture.
      // Confirmation resolves only once startup has actually routed the
      // microphone. A release while startup is pending clears the hold and
      // resolves false, so the surface aborts instead of claiming that
      // uncaptured audio was sent.
      return Promise.resolve(open()).then(
        (ready) => ready && held && Boolean(options.session()),
        () => false,
      );
    },

    holdCommit() {
      if (!held) return false;
      held = false;
      if (authority.desired() !== 'push-to-talk') return false;
      // The release IS the flush, on every wire. The engine holds the whole
      // utterance across natural pauses and commits it only here, then
      // receipts the flush — so this side waits for the committed utterance
      // rather than reconstructing when one is due.
      return options.session()?.detachMic() ?? false;
    },

    holdAbort() {
      if (!held) return;
      held = false;
      transaction.abort();
      if (authority.desired() === 'push-to-talk') options.session()?.abortMic();
    },

    commitMechanic,

    observeSpeech(text, final, scope) {
      if (scope !== undefined) lastScope = scope;
      // Dictation is the posture where recognized speech is never a turn at
      // all: it belongs to the composer, for the person to edit and send.
      if (authority.desired() === 'dictation') {
        if (!final) {
          previewCaption(text);
          return;
        }
        previewCaption(null);
        captionSequence += 1;
        options.onCaptionFinal?.({ id: captionSequence, text }, scope);
        return;
      }
      // A finalized segment arrives only when the engine has committed it, so
      // a transaction is simply open whenever speech is being reported.
      if (transaction.state() !== 'capturing') transaction.begin();
      options.onSegment?.({ text, final }, scope);
      publish(transaction.segment(text, final));
    },

    applyControls(session, values) {
      // The session drops what its wire cannot carry; asking first keeps a
      // caller from believing it asserted something that never left.
      if (!capabilities.controlFrames) return;
      if (values.permissionMode !== undefined && values.permissionMode !== null) {
        session.setPermissionMode(values.permissionMode);
      }
      if (values.inferenceSourceIntent !== undefined) {
        session.setInferenceSourceIntent(values.inferenceSourceIntent);
      }
    },

    prepareForEnrollment() {
      options.endCapture?.();
    },

    reset() {
      held = false;
      // Capture ending is cancellation, not a release: the open transaction
      // closes uncommitted, the same law `stop()` obeys one plane down.
      transaction.abort();
      previewCaption(null);
    },
  };
}
