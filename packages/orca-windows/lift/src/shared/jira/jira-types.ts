// Fire shim at the boundary of: orca src/shared/jira/jira-types.ts
// Mode: shim
// Modifications: Orca's Jira types. The carried work-item link code reads two of them as types only; the shim makes them opaque.
// oxlint-disable-next-line typescript/no-explicit-any -- opaque at the lift's boundary
export type JiraIssue = any
// oxlint-disable-next-line typescript/no-explicit-any -- opaque at the lift's boundary
export type JiraSite = any
