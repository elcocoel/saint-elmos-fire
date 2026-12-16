// Fire shim at the boundary of: orca src/shared/workspace-layout/tab-groups/tab-types.ts
// Mode: shim
// Modifications: Orca's tab types reach the editor, terminal and agent session types. The carried split selection code reads WorkspaceVisibleTabType as a type only; the shim makes it opaque.
// oxlint-disable-next-line typescript/no-explicit-any -- opaque at the lift's boundary
export type WorkspaceVisibleTabType = any
