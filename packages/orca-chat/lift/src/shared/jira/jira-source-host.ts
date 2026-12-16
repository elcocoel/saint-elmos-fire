// Lifted from: orca src/shared/jira/jira-source-host.ts @ v1.4.309 (6c21a7f1b26f)
// Mode: verbatim
// Modifications: none
import {
  getConnectionExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId,
  parseExecutionHostId,
  type ExecutionHostId
} from '../execution-host/execution-host'

export function resolveJiraSourceHostId(args: {
  workspaceHostId?: string | null
  groupExecutionHostId?: string | null
  groupConnectionId?: string | null
}): ExecutionHostId {
  const groupHostId =
    normalizeExecutionHostId(args.groupExecutionHostId) ??
    getConnectionExecutionHostId(args.groupConnectionId)
  const hostId = normalizeExecutionHostId(args.workspaceHostId) ?? groupHostId
  return parseExecutionHostId(hostId)?.kind === 'ssh' ? LOCAL_EXECUTION_HOST_ID : hostId
}
