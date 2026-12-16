// Lifted from: Saint Elmo Systems
// Mode: verbatim
// Modifications: none
'use client';

/**
 * The Push-to-Talk pointer-hold lifecycle, isolated from transport and presentation.
 *
 * One primary pointer owns a hold. Only that exact pointer's matching release
 * commits only after the mic route confirms capture; an early release and
 * every other exit — cancel, lost capture, blur,
 * page hide, visibility loss, mode switch, permission loss, route loss, a
 * second finger's release — aborts (discard, never dispatch). A hold that
 * isn't open ignores exits idempotently instead of re-firing an outcome.
 */

export type PushToTalkHoldOutcome = 'commit' | 'abort';

export type PushToTalkHoldState = {
  readonly pointerId: number | null;
  readonly captureConfirmed: boolean;
};

export type PushToTalkHoldTransition = {
  state: PushToTalkHoldState;
  /** Null when the event had no externally visible effect (ignored duplicate
   *  or a non-owning secondary pointer). */
  outcome: PushToTalkHoldOutcome | null;
};

const IDLE: PushToTalkHoldState = { pointerId: null, captureConfirmed: false };

export function createPushToTalkHold(): PushToTalkHoldState {
  return IDLE;
}

export function isHeld(state: PushToTalkHoldState): boolean {
  return state.pointerId !== null;
}

/** A committed flush owns the input lane until its matching engine receipt.
 * Starting another hold sooner would make one button state represent two sends. */
export function canBeginPushToTalkHold(input: { readonly sending: boolean }): boolean {
  return !input.sending;
}

/** Primary pointer-down begins one hold and captures its pointer ID. A
 *  pointer arriving while another is already held (a second finger) is
 *  rejected — it never starts a competing hold and never ends the first. */
export function beginHold(state: PushToTalkHoldState, pointerId: number): PushToTalkHoldTransition {
  if (state.pointerId !== null) return { state, outcome: null };
  return { state: { pointerId, captureConfirmed: false }, outcome: null };
}

/** Confirm that the owning hold has a live microphone route. Late confirmations
 * from an old or non-owning pointer are ignored. */
export function confirmCapture(
  state: PushToTalkHoldState,
  pointerId: number,
): PushToTalkHoldState {
  if (state.pointerId !== pointerId || state.captureConfirmed) return state;
  return { ...state, captureConfirmed: true };
}

/** An intentional, matching pointer-up. Commits and sends exactly once only
 * after capture exists; releasing while the route is still arming aborts. A
 *  release with no held pointer (duplicate exit) or from a non-owning
 *  pointer (a second finger lifting) is a no-op. */
export function commitHold(state: PushToTalkHoldState, pointerId?: number): PushToTalkHoldTransition {
  if (state.pointerId === null) return { state, outcome: null };
  if (pointerId !== undefined && pointerId !== state.pointerId) return { state, outcome: null };
  return { state: IDLE, outcome: state.captureConfirmed ? 'commit' : 'abort' };
}

/** Pointer-cancel, lost capture, blur, page hide, visibility loss, mode
 *  switch, permission loss, or route loss. Discards — never dispatches —
 *  and can never leak audio into the next hold. Idempotent when nothing is
 *  held, and ignores a non-owning pointer exactly like commitHold. */
export function abortHold(state: PushToTalkHoldState, pointerId?: number): PushToTalkHoldTransition {
  if (state.pointerId === null) return { state, outcome: null };
  if (pointerId !== undefined && pointerId !== state.pointerId) return { state, outcome: null };
  return { state: IDLE, outcome: 'abort' };
}

/** `lostpointercapture` is ambiguous on its own: some platforms fire it as
 *  the *only* signal for an ordinary release (capture drops the instant the
 *  button goes up, before a `pointerup` is dispatched), while others fire it
 *  while the pointer is still physically down (a true capture loss — a
 *  layout shift, an OS gesture stealing the pointer). `event.buttons`
 *  disambiguates: zero means the button is already up, so the loss is a
 *  release we should honor; nonzero means the hold is still physically
 *  engaged, so losing capture is a real abort. */
export function classifyLostPointerCapture(buttons: number): PushToTalkHoldOutcome {
  return buttons === 0 ? 'commit' : 'abort';
}
