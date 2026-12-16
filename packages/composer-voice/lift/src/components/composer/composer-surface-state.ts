// Lifted from: Saint Elmo Systems
// Mode: verbatim
// Modifications: none
export type ComposerSendState = 'idle' | 'ready' | 'uploading' | 'sending' | 'queue';

export type ComposerSendPresentation = Readonly<{
  disabled: boolean;
  state: ComposerSendState;
}>;

type ComposerSendPresentationInput = {
  uploading: boolean;
  sending: boolean;
  canSteer: boolean;
  /** An engine-issued turn exists for a steer to be queued into. */
  steerTarget: boolean;
  value: string;
  attachmentCount: number;
  /**
   * Words that LEFT this device are held here with their outcome unknown. No
   * Send is offered until a read of the canonical record settles them: a
   * second send is exactly what they must not invite.
   */
  awaitingOutcome?: boolean;
};

export function deriveComposerSendPresentation({
  uploading,
  sending,
  canSteer,
  steerTarget,
  value,
  attachmentCount,
  awaitingOutcome = false,
}: ComposerSendPresentationInput): ComposerSendPresentation {
  const hasText = Boolean(value.trim());
  if (uploading) return { disabled: true, state: 'uploading' };
  if (awaitingOutcome) return { disabled: true, state: 'sending' };
  if (sending) {
    // `queue` is offered only when there is a real turn to send into. The
    // control taking the same input from `sending` alone rendered a live Queue
    // affordance over an unanswered gesture — an accepted-looking gesture with
    // nowhere to land, which is the shape Doctrine 1 refuses.
    //
    // An ATTACHMENT counts as payload here, exactly as it does when nothing is
    // running. It used to be ignored on this branch, so a person who pasted an
    // image into a live turn saw a dead control and a draft that would not
    // move — Fire's own text-only carrier presented as a runtime limit. The
    // carrier now holds attachments, and each runtime renders them in its own
    // shape (Codex `localImage`, a Claude image block, Hermes's own
    // `image.attach` before its busy submit).
    return canSteer && steerTarget && (hasText || attachmentCount > 0)
      ? { disabled: false, state: 'queue' }
      : { disabled: true, state: 'sending' };
  }
  return hasText || attachmentCount > 0
    ? { disabled: false, state: 'ready' }
    : { disabled: true, state: 'idle' };
}

export { isComposerSubmitKey } from '../../viewmodels/composer-submit.ts';
