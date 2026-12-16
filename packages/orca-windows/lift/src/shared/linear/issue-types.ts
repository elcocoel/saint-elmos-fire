// Fire shim at the boundary of: orca src/shared/linear/issue-types.ts
// Mode: shim
// Modifications: Orca's Linear issue type. The carried work-item link code reads it as a type only; the shim makes it opaque.
// oxlint-disable-next-line typescript/no-explicit-any -- opaque at the lift's boundary
export type LinearIssue = any
