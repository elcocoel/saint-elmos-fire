// action.ts — the ACT tier's dispatch state machine (VOCABULARY-ROADMAP §1, v1.1).
//
// A declared `action` is a PURE state transition: given the write's before/after
// values and the adapter's outcome, dispatch() computes the ordered UI frames
// (optimistic apply → confirm / rollback) plus the feedback descriptor. It is the
// 1:1 twin of HarnessUI Declared/DeclaredAction.swift, bound by the shared
// fixtures (fixtures/action.fixtures.json) — never edit one twin alone. ADR-0030.
//
// WHY PURE: the real adapter (the HTTP call / the localStorage write) runs at the
// door; its result is handed in as `outcome`. So the *transition* logic — the part
// that must be identical across web and native — carries no IO and is provable by
// fixtures in both languages. The op names (ACTION_OPS, vocabulary.ts) are the twin
// of projections: shared behavior registered by name, never inline in a door.

export type WritePolicy = "optimistic" | "confirmed" | "local";

/** A snapshot of the written field as the UI would show it over the write's life. */
export type WriteState = { value: unknown; busy: boolean; error: string | null };

/** The adapter's result, handed in by the door (or a fixture). */
export type Outcome = { ok: boolean; value?: unknown; error?: string };

/** The transient banner descriptor. `ref` is an UNRESOLVED feedback binding
 *  (e.g. "copy:template.connectorToggled") the render layer resolves via val();
 *  `message` is a already-literal string (the raw adapter error). Exactly one is set. */
export type Feedback = { tone: "ok" | "error"; ref?: string | null; message?: string };

export type Action = {
  op?: string;
  navigate?: string;
  params?: Record<string, unknown>;
  policy?: WritePolicy;
  busyLabel?: string;
  feedback?: { ok?: string; fail?: string };
};

export type DispatchInput = { prev: unknown; next: unknown; outcome: Outcome };
export type DispatchResult = { frames: WriteState[]; feedback: Feedback | null };

/** The first visible frame, emitted before the door awaits IO. Keeping this in
 *  the twin prevents each interpreter from re-deriving optimistic/confirmed/local. */
export function begin(action: Action, prev: unknown, next: unknown): WriteState {
  const policy: WritePolicy = action.policy ?? "confirmed";
  return {
    value: policy === "optimistic" || policy === "local" ? next : prev,
    busy: policy !== "local",
    error: null,
  };
}

// ok → a banner only if the action declared an `ok` message (a local settingsKey
// write with no `ok` says nothing — useSettingsVM.setSettingValue clears feedback).
function okFeedback(action: Action): Feedback | null {
  return action.feedback?.ok ? { tone: "ok", ref: action.feedback.ok } : null;
}

// fail → ALWAYS surfaces (an error is never swallowed): a declared `fail` ref, or
// the raw adapter error when `fail` is "raw" or absent.
function failFeedback(action: Action, error: string): Feedback {
  const fail = action.feedback?.fail;
  return fail && fail !== "raw" ? { tone: "error", ref: fail } : { tone: "error", message: error };
}

/**
 * Compute the ordered write frames + feedback for a declared action.
 *  - optimistic: flip to `next` immediately (busy), then confirm on ok / ROLL BACK
 *    to `prev` on fail.
 *  - confirmed:  hold `prev` (busy) until the outcome, then apply `next` on ok /
 *    keep `prev` on fail.
 *  - local:      client-persisted, synchronous — one frame at `next`, no round-trip.
 */
export function dispatch(action: Action, input: DispatchInput): DispatchResult {
  const { prev, next, outcome } = input;
  const policy: WritePolicy = action.policy ?? "confirmed";

  if (policy === "local") {
    return { frames: [begin(action, prev, next)], feedback: okFeedback(action) };
  }

  const pending = begin(action, prev, next);

  if (outcome.ok) {
    const value = "value" in outcome ? outcome.value : next;
    return { frames: [pending, { value, busy: false, error: null }], feedback: okFeedback(action) };
  }

  const error = outcome.error ?? "";
  return { frames: [pending, { value: prev, busy: false, error }], feedback: failFeedback(action, error) };
}
