// Lifted from: orca src/shared/sidebar-list/sections/worktree-group-entry.ts @ v1.4.310 (7c936cc5dd3f)
// Mode: verbatim
// Modifications: none
import type { ProjectSectionEntry } from './project-section-grouping'
import type { Worktree } from '../../worktree/types'
import type { RenderableFolderWorkspace } from '../folders/folder-workspace-lanes'

export type OrderedGroupEntry = [string, WorktreeGroupEntry]

export type WorktreeGroupEntry = ProjectSectionEntry<Worktree> & {
  /** Folder rows need their owning group even outside repo grouping. */
  folderWorkspaces?: RenderableFolderWorkspace[]
}
