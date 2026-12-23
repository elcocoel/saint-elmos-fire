// Lifted from: orca src/shared/worktree/paths/orca-workspace-layout.ts @ v1.4.315 (6aa3a2aeef65)
// Mode: verbatim
// Modifications: none
export type OrcaWorkspaceLayout = {
  path: string
  nestWorkspaces: boolean
}

export function normalizeWorkspaceDirHistory(value: unknown): OrcaWorkspaceLayout[] {
  return Array.isArray(value) ? value.filter(isOrcaWorkspaceLayout) : []
}

function isOrcaWorkspaceLayout(value: unknown): value is OrcaWorkspaceLayout {
  return (
    typeof value === 'object' &&
    value !== null &&
    'path' in value &&
    typeof value.path === 'string' &&
    'nestWorkspaces' in value &&
    typeof value.nestWorkspaces === 'boolean'
  )
}
