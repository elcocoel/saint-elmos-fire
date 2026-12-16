'use client';

/**
 * The transcribe wire — the {@link VoiceWireAdapter} for a voice service
 * socket that recognizes speech, commits utterances, and — when the socket
 * was opened with an admitted conversation — dispatches each committed
 * utterance server-side and streams the reply's events back on this wire.
 *
 * It is now a NEAR-EMPTY adapter, and that is the point. This socket used to
 * be served by a second backend transcription lifecycle that owned no dispatch
 * posture, no release-only commitment, no discard and no flush receipt — so
 * this file carried a whole translated vocabulary and this side carried the
 * missing guarantees. One backend voice-intake implementation now serves every
 * voice socket (ADR-0109), so the ordinary protocol is what arrives here.
 *
 * What genuinely remains is ENCODING: the same committed utterance is emitted
 * twice, once as the ordinary `text` frame every conversation reads and once
 * in a retired surface's older `transcript` spelling. A modern conversation
 * must read exactly one of them, so this drops the legacy one. That is a
 * mechanical filter over duplicate encodings of one event — not a lifecycle,
 * not a policy, and not a second answer to when an utterance exists.
 */

import type { VoiceWireAdapter } from '../wire-capabilities.ts';

export function transcribeWireAdapter(): VoiceWireAdapter {
  return {
    // The service turns an accepted utterance into its own turn: with a
    // conversation admitted at socket open, dispatch happens server-side and
    // the reply's events stream back on this same socket. The commit on this
    // side is an ATTESTATION of that dispatch, never a second dispatch.
    enginePacedTurns: true,
    // No reasoner is bound to the socket itself, so a typed turn on the live
    // socket has nowhere to run; typed ingress keeps its own lane.
    typedTurns: false,
    decodeInbound: (payload: Record<string, unknown>) => {
      // The retired spelling of a frame we already receive. Reading both would
      // count one utterance twice.
      if (payload.event === 'transcript') return null;
      return payload;
    },
  };
}
