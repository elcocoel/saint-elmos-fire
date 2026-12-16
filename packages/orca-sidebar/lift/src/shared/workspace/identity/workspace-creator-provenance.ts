// Lifted from: orca src/shared/workspace/identity/workspace-creator-provenance.ts @ v1.4.310 (7c936cc5dd3f)
// Mode: verbatim
// Modifications: none
import type { WorkspaceCreatorProvenance } from '../../worktree/types'

export function normalizeWorkspaceCreatorProvenance(
  value: unknown
): WorkspaceCreatorProvenance | undefined {
  if (!value || typeof value !== 'object') {
    return undefined
  }
  const candidate = value as { kind?: unknown; deviceId?: unknown }
  if (candidate.kind === 'host') {
    return { kind: 'host' }
  }
  if (
    candidate.kind === 'paired-device' &&
    typeof candidate.deviceId === 'string' &&
    candidate.deviceId.trim().length > 0
  ) {
    return { kind: 'paired-device', deviceId: candidate.deviceId }
  }
  return undefined
}
