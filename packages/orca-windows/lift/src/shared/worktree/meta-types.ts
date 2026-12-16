// Fire shim at the boundary of: orca src/shared/worktree/meta-types.ts
// Mode: shim
// Modifications: Orca's worktree metadata type reaches the attachment and agent types. The carried attachment code reads WorktreeMeta as a type only; the shim makes it opaque.
// oxlint-disable-next-line typescript/no-explicit-any -- opaque at the lift's boundary
export type WorktreeMeta = any
