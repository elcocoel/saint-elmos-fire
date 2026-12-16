// Fire shim at the boundary of: orca src/renderer/src/store/types.ts
// Mode: shim
// Modifications: AppState is opaque. Orca's is the intersection of 51 store slices (6538 files, React and the whole renderer); the carried renderer files read members of it as types only.
// Four members are typed as Orca's slices type them, because a carried file passes their values on (activity-inbox.ts:138;
// worktree-card-identity-scope.ts:22, folder-workspace-catalog.ts:39; workspace-editor-files.ts:59-69, tabs-slice-contract.ts:30;
// workspace-activity-stamps.ts:102-109 reads a detected worktree's lastActivityAt, worktree-slice-contract.ts:80).
import type { MigrationUnsupportedPtyEntry } from '../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { FolderWorkspace } from '../../../shared/folder-workspaces/folder-workspace-types'
import type { Tab } from '../../../shared/workspace-layout/tab-groups/tab-types'
import type { DetectedWorktreeListResult } from '../../../shared/worktree/types'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AppState = { [member: string]: any; migrationUnsupportedByPtyId: Record<string, MigrationUnsupportedPtyEntry>
  folderWorkspaces: FolderWorkspace[]; unifiedTabsByWorktree: Record<string, Tab[]>
  detectedWorktreesByRepo: Record<string, DetectedWorktreeListResult> }
