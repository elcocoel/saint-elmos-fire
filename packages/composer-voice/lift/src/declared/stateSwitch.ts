// stateSwitch.ts — the ACT tier's async-state alternates selector (VOCABULARY-ROADMAP
// §2, v1.1). A control MAY carry a `stateSwitch`: a state binding (`on`) plus one
// declared alternate control per async state (loading / empty / error). At render
// time the interpreter resolves `on` to a state name and, if that state has a
// declared alternate, renders it INSTEAD of the base control (the three-way model
// picker: spinner / picker / "not checked"; a Toggle → spinner while saving).
//
// THIS FILE is only the SELECTION — pure and fixture-locked: given which alternates
// are declared and the resolved state, which node wins. It is the 1:1 twin of
// HarnessUI Declared/DeclaredStateSwitch.swift, bound by the shared fixtures
// (fixtures/state-switch.fixtures.json) — never edit one twin alone. The render
// layer (web/render.ts ⇄ DeclaredControls.swift) resolves `on` and swaps the node
// this returns; keeping the choice here means both doors swap identically. ADR-0030.

/** The closed set of async states a control may declare an alternate for. Grows
 *  from VOCABULARY-ROADMAP §2, never ad hoc; a stateSwitch keyed on anything else
 *  is drift the validator rejects. */
export const STATE_SWITCH_STATES = ["loading", "empty", "error"] as const;
export type StateName = (typeof STATE_SWITCH_STATES)[number];

/**
 * Which alternate wins. `present` is the alternate keys actually declared on the
 * stateSwitch (its keys minus the reserved `on`); `state` is the resolved value of
 * the `on` binding. Returns the winning state name, or null to render the BASE
 * control — when the state is absent/empty (honest default), not a known state, or
 * has no declared alternate. Never lies: an unknown or undeclared state falls back
 * to the base, it does not invent a frame.
 */
export function selectState(present: string[], state: string | null | undefined): StateName | null {
  if (state == null || state === "") return null;
  if (!(STATE_SWITCH_STATES as readonly string[]).includes(state)) return null;
  return present.includes(state) ? (state as StateName) : null;
}
