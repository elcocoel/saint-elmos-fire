// Fire shim at the boundary of: orca src/shared/ui-chrome/ui-chrome-types.ts
// Mode: shim
// Modifications: Orca's UI chrome types. The carried workspace name code reads JiraIssueKeyCasing as a type only; the shim makes it opaque.
// oxlint-disable-next-line typescript/no-explicit-any -- opaque at the lift's boundary
export type JiraIssueKeyCasing = any
