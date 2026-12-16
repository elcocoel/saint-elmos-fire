// Fire shim at the boundary of: orca src/shared/repository/repo-types.ts
// Mode: shim
// Modifications: Orca's repository record type reaches the git, host and project types. The carried identity code reads Repo as a type only; the shim makes it opaque.
// oxlint-disable-next-line typescript/no-explicit-any -- opaque at the lift's boundary
export type Repo = any
