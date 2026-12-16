'use client';

/**
 * The boundary between RECOGNIZED SPEECH and a COMMITTED UTTERANCE (ADR-0109).
 *
 * The engine owns this boundary. One voice-intake implementation serves every
 * voice socket: it holds the dispatch posture, accumulates across natural
 * pauses, commits only on release when the operator is holding, discards on
 * abort, and receipts the flush. So a finalized operator segment arriving here
 * is not a candidate this side has to judge — it is the engine telling us it
 * already committed.
 *
 * This module therefore does ONE thing: it names that arrival as a committed
 * utterance, exactly once, and hands it to a typed destination. It stages
 * nothing, waits for nothing, and consults no clock.
 *
 * It used to do much more. When the transcribe socket ran a second backend
 * lifecycle with no posture at all, this side had to reconstruct release
 * semantics: stage finalized segments through a hold, watch the recognizer's
 * speech window to guess whether one more was in flight, and settle stranded
 * transactions at the next gesture. Every line of that was compensation for a
 * backend fracture, and it is gone with the fracture — not because the
 * guarantee was dropped, but because the engine now provides it on every wire.
 *
 * This module is owned exclusively by `conversation-voice-controls.ts`.
 */

/** Who realizes the reasoning turn once the boundary is crossed. */
export type CommitMechanic =
  /** The caller dispatches: this side owns what the utterance becomes. */
  | 'local'
  /** The service dispatches it as a turn on this conversation's own reasoner. */
  | 'remote';

export type UtteranceTransactionState = 'idle' | 'capturing' | 'committed' | 'aborted';

export type CommittedUtterance = Readonly<{
  /** Monotonic — a consumer that sees the same id twice is looking at one
   *  utterance, never two. */
  id: number;
  text: string;
  mechanic: CommitMechanic;
}>;

export type UtteranceTransaction = Readonly<{
  state: () => UtteranceTransactionState;
  /** Open a transaction. Idempotent while one is already open. */
  begin: () => void;
  /**
   * One recognized segment. A finalized segment is the engine's committed
   * utterance and is returned as such, exactly once; a partial is display and
   * returns null.
   */
  segment: (text: string, final: boolean) => CommittedUtterance | null;
  /** Close the transaction without committing. The engine's own discard is
   *  what actually drops the speech; this keeps the two in step. */
  abort: () => void;
}>;

export function createUtteranceTransaction(
  mechanic: CommitMechanic,
): UtteranceTransaction {
  let state: UtteranceTransactionState = 'idle';
  let sequence = 0;

  return {
    state: () => state,

    begin() {
      state = 'capturing';
    },

    segment(text, final) {
      if (state !== 'capturing') return null;
      if (!final) return null;
      const trimmed = text.trim();
      // The engine does not commit silence; neither does this.
      if (!trimmed) return null;
      sequence += 1;
      state = 'committed';
      return Object.freeze({ id: sequence, text: trimmed, mechanic });
    },

    abort() {
      if (state !== 'capturing') return;
      state = 'aborted';
    },
  };
}
