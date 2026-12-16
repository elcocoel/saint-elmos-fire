// Fire shim at the boundary of: orca src/shared/workspace-layout/workspace-layout-command-types.ts
// Mode: shim
// Modifications: Orca's layout command types. The carried tab code reads GroupSide and NewGroupSplit, declared here as
// Orca's file declares them (lines 264-272), and LayoutEffects and LayoutStoppedPty, which Orca's file re-exports from
// commands/workspace-layout-pane-outcomes.ts (line 19) and so does this one; the main-process layout commands' own types (CommandOf, LayoutContext,
// LayoutApplyResult and the rest), read only by carried files the window path never calls, are opaque. Orca's file reaches
// the agent session, AI vault and terminal topology types.
export type { LayoutEffects, LayoutStoppedPty } from './commands/workspace-layout-pane-outcomes'

export type GroupSide = 'left' | 'right' | 'up' | 'down'

/** Create a split group and its first tab atomically, never storing an empty group.
 * An optional last-group ID expands the target to a branch, supporting window-retained empty groups beside later splits. */
export type NewGroupSplit = {
  besideGroupId: string
  besideLastGroupId?: string
  direction: GroupSide
}

/* eslint-disable @typescript-eslint/no-explicit-any */
export type CommandOf<_T extends string> = any
export type LayoutApplyResult<_Model> = any
export type LayoutCommandResult = any
export type LayoutContext = any
export type LayoutRefusalCode = string
