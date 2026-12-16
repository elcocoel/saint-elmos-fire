// Lifted from: orca src/shared/workspace-attachments/workspace-attachment-capabilities.ts @ v1.4.310 (7c936cc5dd3f)
// Mode: verbatim
// Modifications: none
export const WORKTREE_LINKED_ITEMS_RUNTIME_CAPABILITY = 'worktree.linked-items.v1'
export const WORKTREE_LINKED_ITEMS_DELTA_RUNTIME_CAPABILITY = 'worktree.linked-items-delta.v1'

export const WORKSPACE_ATTACHMENT_RUNTIME_CAPABILITIES = [
  WORKTREE_LINKED_ITEMS_RUNTIME_CAPABILITY,
  WORKTREE_LINKED_ITEMS_DELTA_RUNTIME_CAPABILITY
] as const
