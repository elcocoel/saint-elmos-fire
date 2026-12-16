'use client';

/**
 * What one voice-service protocol can express (ADR-0109 §2).
 *
 * A protocol reaches the ONE conversation session as a typed, mechanical
 * strategy input — never as a second lifecycle. Beside its message
 * translation it states CAPABILITY FACTS, and the single implementation
 * degrades exactly the capability a wire cannot carry.
 *
 * A fact declared here is the only honest way to disable an affordance. No
 * branch anywhere may ask "which protocol is this?", and no caller may hold a
 * protocol-shaped copy of a policy: it reads the fact and the ONE policy
 * mechanically stops offering what the fact denies.
 *
 * Every fact defaults to CAPABLE, so a wire declares only what it cannot do.
 */

export type VoiceWireAdapter = Readonly<{
  /** Translate one wire message into the session's neutral inbound
   *  vocabulary, or null to drop what this session does not consume. */
  decodeInbound?: (payload: Record<string, unknown>) => Record<string, unknown> | null;
  /** Translate/filter one outbound event for this wire, or null to drop a
   *  verb the wire does not speak. */
  encodeOutbound?: (payload: Record<string, unknown>) => Record<string, unknown> | null;

  // ── capability facts ──────────────────────────────────────────────────────

  /** The service answers a barge candidate with its own speech verdict, so
   *  playback can duck-then-confirm. False ⇒ a sustained-energy candidate
   *  hard-confirms, because there is no verdict coming to confirm it. */
  speechVerdict?: boolean;
  /** The service acknowledges the selected dispatch posture on each
   *  connection, and receipts a committed flush. False ⇒ both confirm
   *  locally: waiting on a receipt this wire never sends would strand capture
   *  behind a gate that can never open. */
  acknowledgesDispatch?: boolean;
  /** The wire carries the control verbs — dispatch posture, permission
   *  posture, model intent, speaker enrollment. False ⇒ none of them is ever
   *  sent, and any posture they would have carried is held on this side. */
  controlFrames?: boolean;
  /** The service turns accepted speech into its own reply turn. False ⇒ an
   *  accepted utterance yields text and nothing else, so the caller decides
   *  what becomes a turn — which is exactly what lets a posture the wire
   *  cannot carry still be honored, on this side, by the same policy. */
  enginePacedTurns?: boolean;
  /** The wire accepts a typed turn on the live socket. */
  typedTurns?: boolean;
}>;

/** The same facts, resolved — no optionality, so a reader never re-derives a
 *  default and two readers can never disagree about one. */
export type VoiceWireCapabilities = Readonly<{
  speechVerdict: boolean;
  acknowledgesDispatch: boolean;
  controlFrames: boolean;
  enginePacedTurns: boolean;
  typedTurns: boolean;
}>;

/** The unconstrained wire: everything expressible. This is what a session
 *  with no adapter speaks. */
export const FULL_VOICE_WIRE_CAPABILITIES: VoiceWireCapabilities = Object.freeze({
  speechVerdict: true,
  acknowledgesDispatch: true,
  controlFrames: true,
  enginePacedTurns: true,
  typedTurns: true,
});

export function wireCapabilities(wire?: VoiceWireAdapter | null): VoiceWireCapabilities {
  if (!wire) return FULL_VOICE_WIRE_CAPABILITIES;
  return Object.freeze({
    speechVerdict: wire.speechVerdict ?? true,
    acknowledgesDispatch: wire.acknowledgesDispatch ?? true,
    controlFrames: wire.controlFrames ?? true,
    enginePacedTurns: wire.enginePacedTurns ?? true,
    typedTurns: wire.typedTurns ?? true,
  });
}
