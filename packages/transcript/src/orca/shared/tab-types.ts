// Ported from stablyai/orca @ ccd4592: src/shared/tab-types.ts
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes:
//   1. Only the split-layout types are kept (TabGroupSplitDirection, TabGroupLayoutNode, TabGroup).
//   2. TabGroup drops worktreeId: Fire has one layout per browser, not one per worktree.

export type TabGroupSplitDirection = 'horizontal' | 'vertical'

export type TabGroupLayoutNode =
  | { type: 'leaf'; groupId: string }
  | {
      type: 'split'
      direction: TabGroupSplitDirection
      first: TabGroupLayoutNode
      second: TabGroupLayoutNode
      /** Flex ratio of the first child (0–1). Defaults to 0.5 if absent. */
      ratio?: number
    }

export type TabGroup = {
  id: string
  activeTabId: string | null
  tabOrder: string[] // canonical visual order of tab IDs
  /** Per-group MRU, newest last, restores the previous tab on close instead of a visual neighbor.
   * Legacy sessions omit it; hydration seeds from activeTabId so split groups keep independent histories. */
  pinnedFileIds?: string[]
  previewFileId?: string
  recentTabIds?: string[]
}
