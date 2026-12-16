// Fire shim at the boundary of: orca src/shared/folder-workspaces/folder-workspace-types.ts
// Mode: shim
// Modifications: Orca's folder workspace record type reaches the worktree types. The carried folder-workspace identity code reads it as a type only; the shim makes it opaque.
// oxlint-disable-next-line typescript/no-explicit-any -- opaque at the lift's boundary
export type FolderWorkspace = any
