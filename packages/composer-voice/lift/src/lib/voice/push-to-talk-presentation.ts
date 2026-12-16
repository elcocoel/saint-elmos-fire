// Lifted from: Saint Elmo Systems
// Mode: verbatim
// Modifications: none
'use client';

import type { VoiceMode } from './audio-session';

/**
 * Push-to-Talk's visual/accessibility state, derived only from input facts.
 * Never fed by micMuted or Conversation's listening-derived visuals —
 * Push-to-Talk ready must look enabled and unmistakable on its own terms, and no
 * state may inherit another mode's styling (DESIGN-VOICE-MODES.md).
 */
export type PushToTalkPresentationState =
  | 'unsupported'
  | 'ready'
  | 'arming'
  | 'transmitting'
  | 'sending'
  | 'aborted';

const PUSH_TO_TALK_CONTROL_NAMES: Readonly<Record<PushToTalkPresentationState, string>> = Object.freeze({
  unsupported: 'Push to talk unavailable',
  ready: 'Push to talk',
  arming: 'Starting push to talk',
  transmitting: 'Release to send',
  sending: 'Sending voice message',
  aborted: 'Push to talk cancelled',
});

export function getPushToTalkControlName(state: PushToTalkPresentationState): string {
  return PUSH_TO_TALK_CONTROL_NAMES[state];
}

export type PushToTalkPresentationInput = {
  voiceSupported: boolean;
  voiceMode: VoiceMode;
  /** The voice session is open (WS live), independent of whether Push to Talk is
   *  the current speak-target's mode. */
  listening: boolean;
  /** From the pointer-hold reducer: a primary pointer is currently down. */
  held: boolean;
  /** Capture has actually begun — the mic bus consumer is attached and the
   *  engine has acknowledged release-dispatch posture. False during the
   *  brief window between pointer-down and that confirmation. */
  captureConfirmed: boolean;
  /**
   * A commit is outstanding: audio left, and the ENGINE has not yet answered it
   * (admitted or refused).
   *
   * This used to say "the engine has not yet started speaking back", which
   * described a fence the code did not have — the caller settled it on
   * `detachMic()`, a transport outcome, so the state lasted about one render
   * tick and could never be read. WO3-B binds it to the admission signal; the
   * word now names what the caller actually waits for.
   */
  sending: boolean;
  /** True for the render immediately following an abort; the caller clears
   *  it (e.g. on next hold-start or after a short flash window). */
  justAborted: boolean;
};

export function derivePushToTalkPresentation(input: PushToTalkPresentationInput): PushToTalkPresentationState {
  if (!input.voiceSupported) return 'unsupported';
  if (input.justAborted) return 'aborted';
  if (input.voiceMode !== 'push-to-talk') return 'ready';
  if (input.held) return input.captureConfirmed ? 'transmitting' : 'arming';
  if (input.sending) return 'sending';
  return 'ready';
}
