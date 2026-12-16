// Lifted from: Saint Elmo Systems
// Mode: verbatim
// Modifications: none
/**
 * THE cancel-turn state machine: one exact turn, and no claim beyond its witness.
 *
 * ── what this replaces ──────────────────────────────────────────────────────
 *
 * `interruptSession` built its `ControlAcknowledgement` — all four effects,
 * `reasoning_cancelled` among them — from the door's own projection, BEFORE the
 * request was dispatched. It then fired the round trip into a floating promise
 * whose only job was to abort the browser transport, and turned every non-2xx,
 * including a 404 meaning "that turn already ended", into a session error the
 * rail renders as `failed`.
 *
 * Three separate over-claims in one function:
 *
 *   * a stop was reported as cancellation before anything was even asked;
 *   * HTTP 200 was treated as proof of reasoning cessation, when it means only
 *     that the authority accepted the request and called `task.cancel()`;
 *   * a race the operator cannot lose (the turn ended a beat before the press)
 *     was rendered as a system fault.
 *
 * ── the rule ────────────────────────────────────────────────────────────────
 *
 * **`reasoning_cancelled` and `transport_retired` are claimable only against a
 * witnessed durable terminal for that exact turn.** Everything softer than that
 * gets a softer word: `accepted` when the authority took it, `no_live_turn`
 * when there was nothing to take, `unknown` when nothing answered.
 *
 * Local effects are different in kind and are claimed immediately, because they
 * are this browser's own and it can see them happen: dropping playback and
 * suppressing further synthesis are things the door DID, not things it was told.
 *
 * ── what this deliberately does NOT do ──────────────────────────────────────
 *
 * It never invents a terminal. A 404 with no witnessable durable terminal
 * projects none. It does release this door's own hold on the turn, because the
 * authority said the turn no longer runs, and a hold nothing can end is a
 * wedged conversation (run 2 F1) — the release says so and claims no ending. Manufacturing `cancelled` to make the UI tidy is the
 * same fabrication one layer down from the one this file exists to remove.
 *
 * React-free, DOM-free, transport-free. Rosetta-portable — the native door owes
 * the same machine, not a second opinion about it.
 */

import type { ConversationTurnProjection } from './conversationTurnProjection';
import type {
  ControlAcknowledgement,
  ControlEffect,
  ConversationIdentity,
  TurnAddress,
  TurnTerminal,
} from './operatorIntent';

/** What one dispatch of a stop learned. Never more than it learned. */
export type CancelDispatchOutcome =
  /** The authority took the request and acted on the exact turn. */
  | Readonly<{ kind: 'accepted' }>
  /**
   * There is no such live turn — already terminal, stale, or queued. `ended`
   * is the authority saying THIS turn is not running there any more (404, or a
   * different turn running); a queued turn is not ended. Absent means unknown.
   */
  | Readonly<{ kind: 'no_live_turn'; detail: string; ended?: boolean }>
  /** The authority refused, or the route broke. */
  | Readonly<{ kind: 'failed'; detail: string }>
  /** Nothing answered in time. This is not a verdict in either direction. */
  | Readonly<{ kind: 'unknown'; detail: string }>;

export type CancelTurnPorts = Readonly<{
  /**
   * WHICH turn this stop addresses. Optional, and defaults to the door's own
   * projection of engine receipts.
   *
   * A door overrides it for one case and one only: a turn this browser never
   * submitted, whose exact id the runtime published on `/council/presence`.
   * That is still an ENGINE-ISSUED id read off a receipt — the same rule, a
   * different receipt — and it is why a stop works on a session opened in a
   * second tab instead of silently falling back to "whatever is running in this
   * conversation", which is what it used to do.
   */
  resolveAddress?: (conversation: ConversationIdentity) => TurnAddress | null;
  /**
   * Stop this browser's own output for the addressed turn. Synchronous and
   * unconditional: the operator pressed Stop while hearing it, and waiting for
   * a round trip before going quiet is the one part of "stop" that needs no
   * authority at all.
   */
  dropLocalOutput: (address: TurnAddress) => void;
  /** Ask the authority to cancel THIS turn. */
  requestCancellation: (address: TurnAddress) => Promise<CancelDispatchOutcome>;
  /**
   * Read the durable event stream for this EXACT turn and answer how it ended,
   * or `null` when no terminal could be witnessed inside the caller's budget.
   * `null` is a real answer — "we did not see it" — and never a terminal.
   */
  witnessDurableTerminal: (address: TurnAddress) => Promise<TurnTerminal | null>;
  /** The turn is over: release this browser's transport and pending prompts. */
  retireLocalTransport: (address: TurnAddress) => void;
}>;

const LOCAL_EFFECTS: readonly ControlEffect[] = Object.freeze([
  'playback_dropped',
  'synthesis_suppressed',
]);

/**
 * Decode one cancel response into exactly one honest outcome.
 *
 * The status classes are not interchangeable, and collapsing them is what made
 * every stop look like a fault:
 *
 *   * **2xx carrying `native.observation`** — the runtime answered the stop
 *     itself. `refused` is a real refusal and `unreadable` is a real "we do not
 *     know"; neither is an acceptance, and both arrive with a 200 because a
 *     runtime's refusal is not a Fire status code.
 *   * **404** — the authority holds no live turn here. A RECONCILIATION.
 *   * **409** — `stale_turn_address` or `turn_not_executing`: the authority is
 *     refusing to stop the wrong turn (ADR-0111 §7), and its own words name the
 *     turn that IS running. Also a reconciliation, never a failure.
 *   * **408 / 504** — nobody answered. `unknown`.
 *   * anything else non-2xx — a real refusal, reported as one, by name.
 */
export function readCancelDispatch(
  status: number,
  body: unknown,
): CancelDispatchOutcome {
  const named = (typeof body === 'object' && body !== null
    ? (body as Record<string, unknown>)
    : {}) as Record<string, unknown>;

  if (status >= 200 && status < 300) {
    // A 2xx used to be the whole answer. It no longer is: since the route asks
    // the runtime's OWN interrupt before it does anything itself, a 200 can
    // carry the runtime having REFUSED the stop, or an answer nobody could
    // read. Both are still 2xx by the same rule `/steer` obeys — a refusal the
    // runtime stated is its own refusal, not a Fire status code — so the fact
    // is in the body and reading the status alone would report the runtime's
    // "no" as this door's "accepted".
    const native = named.native;
    const observation = typeof native === 'object' && native !== null
      ? (native as Record<string, unknown>).observation
      : undefined;
    if (observation === 'refused') {
      const detail = typeof (native as Record<string, unknown>).error === 'string'
        ? ((native as Record<string, unknown>).error as string)
        : '';
      return Object.freeze({
        kind: 'failed' as const,
        detail: detail || 'the runtime refused the stop',
      });
    }
    if (observation === 'unreadable') {
      // The interrupt may have arrived. Nothing was re-sent and nothing was
      // killed, so this is the one honest word for it.
      const detail = typeof (native as Record<string, unknown>).error === 'string'
        ? ((native as Record<string, unknown>).error as string)
        : '';
      return Object.freeze({
        kind: 'unknown' as const,
        detail: detail || 'the runtime did not confirm the stop',
      });
    }
    return Object.freeze({ kind: 'accepted' as const });
  }

  const error = typeof named.error === 'string' && named.error.trim() ? named.error : '';
  const code = typeof named.code === 'string' && named.code.trim() ? named.code : '';

  if (status === 404 || status === 409) {
    return Object.freeze({
      kind: 'no_live_turn' as const,
      detail: error || code || 'the runtime holds no live turn at this address',
      // Queued behind another turn is the one 404/409 whose turn still lives.
      ended: code !== 'turn_not_executing',
    });
  }
  if (status === 408 || status === 504) {
    return Object.freeze({
      kind: 'unknown' as const,
      detail: error || 'the runtime did not confirm the stop in time',
    });
  }
  return Object.freeze({
    kind: 'failed' as const,
    detail: error || code || `the runtime refused the stop (${status})`,
  });
}

/**
 * Cancel the live turn on this conversation, and answer exactly what happened.
 *
 * The acknowledgement is always built while the projection still holds the
 * turn, so it can name the turn it addressed; the terminal is projected
 * afterwards. Reversing those two would produce an acknowledgement whose
 * `address` is `null` for the very turn it just ended.
 */
export async function cancelTurn(
  projection: ConversationTurnProjection,
  conversation: ConversationIdentity,
  ports: CancelTurnPorts,
): Promise<ControlAcknowledgement> {
  const address = ports.resolveAddress
    ? ports.resolveAddress(conversation)
    : projection.addressFor('cancel-turn', conversation);

  const answer = (
    outcome: ControlAcknowledgement['outcome'],
    effects: readonly ControlEffect[],
    detail: string,
  ): ControlAcknowledgement =>
    Object.freeze({
      facet: 'cancel-turn' as const,
      conversation,
      address,
      outcome,
      effects: Object.freeze([...effects]),
      detail,
    });

  if (address === null) {
    // No engine-issued address means no dispatch. A conversation id is not a
    // turn, and asking the runtime to pick one is the guess this whole
    // convergence removed (ADR-0110 §2).
    return answer(
      'no_live_turn',
      [],
      `no live turn in ${conversation.conversationId} to cancel-turn`,
    );
  }

  ports.dropLocalOutput(address);
  const dispatch = await ports.requestCancellation(address);

  if (dispatch.kind === 'failed' || dispatch.kind === 'unknown') {
    // The transport survives both. A refusal means the turn is still running;
    // an unanswered stop means we do not know, and killing the stream would
    // destroy the one channel that could still tell us.
    return answer(dispatch.kind, LOCAL_EFFECTS, `${address.turnId}: ${dispatch.detail}`);
  }

  const terminal = await ports.witnessDurableTerminal(address);

  if (terminal === null && dispatch.kind === 'no_live_turn' && dispatch.ended === true) {
    // THE WEDGE (run 2 F1). The authority says this exact turn no longer runs,
    // and shared history holds no ending for it: the executor finished it and
    // KEPT its tail (a refused flush — `pendingShared`), which replays on the
    // conversation's next accepted write. Holding the turn here forever is
    // what made the door show WORKING with a Stop that did nothing and no way
    // to reach that next write. So the door stops watching and frees the
    // conversation — and claims no terminal, because none was witnessed.
    projection.releaseEnded(address);
    ports.retireLocalTransport(address);
    return answer(
      'no_live_turn',
      [...LOCAL_EFFECTS, 'transport_retired'],
      `${address.turnId} is no longer running (${dispatch.detail}); its ending is not in shared history yet — `
        + 'if the agent kept it, it is stored with the next message',
    );
  }

  if (terminal === null) {
    return answer(
      dispatch.kind === 'accepted' ? 'accepted' : 'no_live_turn',
      LOCAL_EFFECTS,
      dispatch.kind === 'accepted'
        ? `the runtime accepted the stop for ${address.turnId}; no durable terminal witnessed yet`
        : `${address.turnId}: ${dispatch.detail}`,
    );
  }

  // A terminal is witnessed. `reasoning_cancelled` belongs to the `cancelled`
  // terminal alone — a turn that raced us to `completed` was not cancelled by
  // anybody, and saying so is the difference between a record and a story.
  const cancelled = terminal === 'cancelled';
  const acknowledgement = answer(
    cancelled || dispatch.kind === 'accepted' ? 'applied' : 'no_live_turn',
    cancelled
      ? [...LOCAL_EFFECTS, 'reasoning_cancelled', 'transport_retired']
      : [...LOCAL_EFFECTS, 'transport_retired'],
    cancelled
      ? `${address.turnId} ended as cancelled`
      : `${address.turnId} ended as ${terminal} before the stop took effect`,
  );

  projection.projectTerminal(address, terminal);
  ports.retireLocalTransport(address);
  return acknowledgement;
}
