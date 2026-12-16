// Fire shim at the boundary of: orca src/renderer/src/components/sidebar/workspace-card/controller/use-worktree-card-controller.ts
// Mode: shim
// Modifications: WorktreeCardController is opaque. Orca's is the return of a React hook composing 13 others over the window's store; the carried card-facts builder reads it as a type only.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type WorktreeCardController = any
