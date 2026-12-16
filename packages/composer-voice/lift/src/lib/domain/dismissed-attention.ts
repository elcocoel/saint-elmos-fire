// Lifted from: Saint Elmo Systems
// Mode: verbatim
// Modifications: none
/**
 * A DISMISSAL QUIETS ONE PIECE OF EVIDENCE — NEVER A CONVERSATION.
 *
 * Two surfaces present the same session failure: the floor's status row, and
 * that session's row in the rail. One rule decides whether either of them may
 * still demand attention, and it lives here so the two can never disagree.
 *
 * The rule is keyed to the EVIDENCE, not to the session. A dismissal records the
 * exact text the operator read and set aside. That distinction is the whole
 * mechanism:
 *
 *   * the SAME text re-asserting itself stays quiet. Fire's two most repetitive
 *     producers re-fire an identical message indefinitely — the conversation's
 *     speech-recovery effect (`Voice: could not read this conversation's speech
 *     — …`) re-runs on every selection and roster change, and the delivery
 *     observer re-publishes `Live updates are unavailable for this conversation
 *     (…)` on every snapshot. A dismissal keyed to the session id alone would be
 *     revoked by the very next repeat, and a single speech-manifest problem
 *     would own the surface for as long as it lasted;
 *
 *   * DIFFERENT text is genuinely new evidence and revives attention at once,
 *     with no timer and no gesture;
 *
 *   * once a scope carries no failure at all — a real recovery — its dismissals
 *     are dropped (`pruneDismissedAttention`), so the same message recurring
 *     after a good turn is new again and is allowed to shout.
 *
 * Nothing here deletes anything. The evidence stays in the view model's own
 * slots and in the durable record behind them; a dismissed failure keeps its
 * calm `Needs attention` row in the rail and stays readable. What a dismissal
 * withdraws is PROMINENCE: the floor's status row, and promotion into the
 * agent's active-session set (which drives the agent chip and its busy dot).
 */

/** Scope key (`sessionScopeKey(endpoint, session)`) → the exact texts set aside. */
export type DismissedAttention = Readonly<Record<string, ReadonlySet<string>>>;

/** Stable empty value, so a non-visible workspace does not churn prop identity. */
export const NO_DISMISSED_ATTENTION: DismissedAttention = Object.freeze({});

/**
 * A failure that carries no message is still one distinguishable thing. It gets
 * a sentinel rather than being dropped, because "failed, and said nothing" must
 * not silently match "failed, and said something".
 */
const NO_MESSAGE = '';

function evidenceOf(message: string | null | undefined): string {
  return message == null ? NO_MESSAGE : message;
}

export function isAttentionDismissed(
  state: DismissedAttention,
  scope: string,
  message: string | null | undefined,
): boolean {
  return state[scope]?.has(evidenceOf(message)) ?? false;
}

export function dismissAttention(
  state: DismissedAttention,
  scope: string,
  message: string | null | undefined,
): DismissedAttention {
  const evidence = evidenceOf(message);
  const current = state[scope];
  if (current?.has(evidence)) return state;
  const next = new Set(current ?? []);
  next.add(evidence);
  return { ...state, [scope]: next };
}

/**
 * Drop every scope that no longer carries failure evidence. Returns the SAME
 * reference when nothing changed — this runs from an effect over the error maps,
 * and a fresh object every pass would re-render forever.
 */
export function pruneDismissedAttention(
  state: DismissedAttention,
  stillFailing: (scope: string) => boolean,
): DismissedAttention {
  const scopes = Object.keys(state);
  const survivors = scopes.filter(stillFailing);
  if (survivors.length === scopes.length) return state;
  if (survivors.length === 0) return NO_DISMISSED_ATTENTION;
  return Object.fromEntries(survivors.map((scope) => [scope, state[scope]]));
}

export type SelectedAttention = {
  /** What the floor's status row says, or `null` for no row at all. */
  readonly message: string | null;
  /** Whether that row may offer Dismiss. */
  readonly dismissible: boolean;
};

export const NO_ATTENTION: SelectedAttention = Object.freeze({
  message: null,
  dismissible: false,
});

/**
 * What the floor shows for the conversation in view.
 *
 * `widgetError` is a consent or ask failure. Those live INSIDE their own widget,
 * which owns the recovery gesture, so the status row neither speaks for them nor
 * offers to dismiss them — a Dismiss that cannot clear its own source is a lie
 * about what the button does.
 *
 * Note what is NOT here: no text matching, no classification, no allow-list. The
 * row does not read a message and decide what kind of failure it is. It is
 * dismissible because the operator can see it and it belongs to this session —
 * and it is quiet because that exact text was already set aside.
 */
export function projectSelectedAttention({
  scope,
  sessionError,
  widgetError = null,
  dismissed,
}: {
  scope: string;
  sessionError: string | null;
  widgetError?: string | null;
  dismissed: DismissedAttention;
}): SelectedAttention {
  if (widgetError != null) return { message: widgetError, dismissible: false };
  if (sessionError === null) return NO_ATTENTION;
  if (isAttentionDismissed(dismissed, scope, sessionError)) return NO_ATTENTION;
  return { message: sessionError, dismissible: true };
}
