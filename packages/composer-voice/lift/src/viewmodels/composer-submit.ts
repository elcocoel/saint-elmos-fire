// Lifted from: Saint Elmo Systems
// Mode: verbatim
// Modifications: none
import {
  mergeComposerContent,
  type FireComposerContent,
  type FireComposerDraft,
} from '../lib/workspace/fire-workspace-cache.ts';

export type ComposerSubmissionKind = 'send' | 'steer' | null;

export function isComposerSubmitKey(event: { key: string; shiftKey: boolean }): boolean {
  return event.key === 'Enter' && !event.shiftKey;
}

/**
 * What one Send gesture IS, in this conversation's current state.
 *
 * `sending` and `steerTarget` are two different facts and the difference is
 * the whole of this function. `sending` means "wait" — it is true while the
 * engine holds a turn here AND while this door's own unanswered gesture is
 * outstanding. `steerTarget` means "there is an engine-issued turn these words
 * would be delivered into". Only the second may produce a `steer`.
 *
 * Steering used to be chosen from `sending` alone. That read a BUSY FLAG as a
 * CONTROL TARGET: a pending gesture, a dispatch still settling, a warm socket —
 * anything that made the door say "wait" — silently converted the operator's
 * next message into a steer aimed at a turn no runtime held, which the runtime
 * then answered "no turn in flight" while the words went nowhere. A gesture
 * authorizes no control facet (ADR-0110); neither does a boolean derived from
 * one.
 *
 * ── WHAT A BUSY DOOR WITH NO ADDRESS DOES NOW (2026-09-18) ──────────────────
 *
 * It sends, through the ordinary path, and lets the authority answer.
 *
 * It used to return `null`: the gesture was dropped where it stood, on the
 * reasoning that refusing is honest when nothing is addressable. Refusing IS
 * honest — but this refusal was silent and, worse, it was a decision about
 * what is running taken by the party least able to know. `steerTarget` is a
 * fact about THIS door's projection of engine receipts, so a conversation
 * opened in another tab, a reload, a missed receipt or a roster row that
 * arrived before its admission all produce "busy, and no address here" — and
 * every Enter after that did nothing at all, with nothing said.
 *
 * The engine now resolves exactly this case on the ordinary ingress: `POST
 * /agents/{id}/turn` asks its own live-turn registry, delivers into the running
 * turn through the runtime's own mid-turn operation if there is one, and admits
 * a new turn only when the registry positively reports none. So sending is not
 * a guess — it is handing the question to the one authority that holds the
 * answer, which is the same thing the steer path does with an address it holds.
 *
 * The double-tap guard is unchanged and is where it always was:
 * `pendingSubmission` is set the instant a send is dispatched, so a second
 * press while the first is unanswered still produces nothing.
 */
export function chooseComposerSubmission({
  uploading,
  sending,
  pendingSubmission,
  steering,
  hasContent,
  canSteer,
  steerTarget,
}: {
  uploading: boolean;
  sending: boolean;
  pendingSubmission: boolean;
  steering: boolean;
  hasContent: boolean;
  canSteer: boolean;
  /** An ENGINE-ISSUED turn exists here that a steer would address. */
  steerTarget: boolean;
}): ComposerSubmissionKind {
  if (uploading || !hasContent) return null;
  if (sending && canSteer && steerTarget) return steering ? null : 'steer';
  return pendingSubmission ? null : 'send';
}

/**
 * Clears only the visible composer while retaining an immutable pending backup.
 * The backup is removed only after explicit acceptance. A failure merges it in
 * front of anything typed while the submission was pending.
 */
export async function submitComposerDraft(
  submitted: FireComposerContent,
  update: (change: (draft: FireComposerDraft) => FireComposerDraft) => void,
  submit: () => boolean | Promise<boolean>,
): Promise<boolean> {
  const pending: FireComposerContent = {
    value: submitted.value,
    attachments: submitted.attachments.map((attachment) => ({ ...attachment })),
  };
  update((current) => ({
    ...current,
    value: '',
    attachments: [],
    pendingSubmission: pending,
  }));

  let accepted = false;
  try {
    accepted = (await submit()) === true;
  } catch {
    accepted = false;
  }

  update((current) => {
    // A newer submission owns this slot now; never settle or overwrite it.
    if (current.pendingSubmission !== pending) return current;
    // The words LEFT and nobody said what became of them: they are held,
    // visibly, until a read of the canonical record settles them — never
    // spent as if sent, never handed back as an ordinary draft to send twice.
    if (current.pendingOutcome === 'unknown') return current;
    const { pendingSubmission: _settled, pendingCorrelationKey: _key, ...remaining } = current;
    const visible = { value: current.value, attachments: current.attachments };
    return accepted
      ? remaining
      : { ...remaining, ...mergeComposerContent(pending, visible) };
  });
  return accepted;
}

/**
 * Input into a RUNNING turn has its own durable submission path: it clears and
 * settles the visible composer and restores the WHOLE delivery if the runtime
 * never took it, leaving an in-flight send backup untouched.
 *
 * It used to clear and restore text alone, because the carrier underneath it
 * was text alone. Now that a delivery may carry attachments, restoring only the
 * words would silently keep an image the runtime refused — the composer would
 * look ready to resend something that had already gone, or had not.
 */
export async function submitComposerSteer(
  submitted: FireComposerContent,
  update: (change: (draft: FireComposerDraft) => FireComposerDraft) => void,
  submit: () => boolean | Promise<boolean>,
): Promise<boolean> {
  const pending: FireComposerContent = {
    value: submitted.value,
    attachments: submitted.attachments.map((attachment) => ({ ...attachment })),
  };
  update((current) => ({
    ...current,
    value: '',
    attachments: [],
    pendingSteer: pending,
  }));

  let accepted = false;
  try {
    accepted = (await submit()) === true;
  } catch {
    accepted = false;
  }

  update((current) => {
    // Overlap is blocked by the controller; still fail closed if ownership changed.
    if (current.pendingSteer !== pending) return current;
    const { pendingSteer: _settled, ...remaining } = current;
    if (accepted) return remaining;
    return {
      ...remaining,
      ...mergeComposerContent(pending, {
        value: current.value,
        attachments: current.attachments,
      }),
    };
  });
  return accepted;
}
