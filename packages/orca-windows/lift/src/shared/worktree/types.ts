// Fire shim at the boundary of: orca src/shared/worktree/types.ts
// Mode: shim
// Modifications: Orca's worktree types re-export most of Orca's shared types (1000 files). The carried claim, identity and attachment code reads five of them as types only; the shim declares the three whose fields it reads as Orca's file does (WorkspaceAttachmentOrigin, WorkspaceAttachment, WorkspaceLinkedItem, lines 14-49) and makes Worktree and WorkspaceCreatorProvenance opaque.
import type { ExecutionHostId } from '../execution-host/execution-host'
import type { TaskSourceContext } from '../work-items/task-source-context'

// Declared as Orca's file declares them (lines 14-49): the carried attachment code reads their fields.
export type WorkspaceAttachmentOrigin = {
  kind: 'observed'
  tabId: string
  paneKey?: string
  hostId?: ExecutionHostId
  label?: string
  agent?: string
  sessionId?: string
}

export type WorkspaceAttachment = {
  provider: 'github' | 'gitlab' | 'linear' | 'jira' | 'bitbucket' | 'azure-devops' | 'gitea'
  type: 'issue' | 'pr' | 'mr'
  number: number
  identifier?: string
  title?: string
  url?: string
  repoId?: string
  linearIdentifier?: string
  jiraIdentifier?: string
  linearWorkspaceId?: string
  linearOrganizationUrlKey?: string
  taskSourceContext?: TaskSourceContext
  origins?: WorkspaceAttachmentOrigin[]
}

export type WorkspaceLinkedItem = {
  provider: 'github' | 'gitlab' | 'linear' | 'jira'
  type: 'issue' | 'pr' | 'mr'
  number: number
  title: string
  url: string
  linearIdentifier?: string
  jiraIdentifier?: string
  repoId?: string
}

// oxlint-disable-next-line typescript/no-explicit-any -- opaque at the lift's boundary
export type Worktree = any
// oxlint-disable-next-line typescript/no-explicit-any -- opaque at the lift's boundary
export type WorkspaceCreatorProvenance = any
