// Fire shim at the boundary of: orca src/renderer/src/store/slices/tabs/tabs-slice-contract.ts
// Mode: shim
// Modifications: Orca's tabs slice type, with only what the carried tab actions read: the per-workspace fields and the
// two actions Fire runs (dropUnifiedTab, moveUnifiedTabToGroup), typed as Orca types them (tabs-slice-contract.ts:13-34,
// 168-180); the rest of the slice is opaque. Orca's file reaches zustand, React and the whole renderer through its
// session hydration types.
import type { AppState } from '../../types'
import type { Tab, TabGroup, TabGroupLayoutNode } from '../../../../../shared/workspace-layout/tab-groups/tab-types'

export type TabSplitDirection = 'left' | 'right' | 'up' | 'down'

/** A new group beside `sourceGroupId`, created in the same update as the tab that fills it. */
export type TabSplitTarget = {
  sourceGroupId: string
  splitDirection: TabSplitDirection
  /** false leaves the worktree's active group where it was. */
  activate?: boolean
}

export type TabsSlice = {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  [member: string]: any
  unifiedTabsByWorktree: Record<string, Tab[]>
  groupsByWorktree: Record<string, TabGroup[]>
  activeGroupIdByWorktree: Record<string, string>
  layoutByWorktree: Record<string, TabGroupLayoutNode>
  moveUnifiedTabToGroup: (
    tabId: string,
    targetGroupId: string,
    opts?: { index?: number; activate?: boolean; recordInteraction?: boolean }
  ) => boolean
  dropUnifiedTab: (
    tabId: string,
    target: {
      groupId: string
      index?: number
      splitDirection?: TabSplitDirection
    }
  ) => boolean
}

// The store's set and get, over Orca's whole AppState, which the store/types.ts shim keeps opaque: the state a set's
// callback receives is opaque here too, as the actions spread it whole into Orca's own helpers.
/* eslint-disable @typescript-eslint/no-explicit-any */
export type TabsSliceSet = (partial: any, replace?: false) => void
export type TabsSliceGet = () => AppState
