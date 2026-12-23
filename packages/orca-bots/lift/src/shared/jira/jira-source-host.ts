// Lifted from: orca src/shared/jira/jira-source-host.ts @ v1.4.315 (6aa3a2aeef65)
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
  group?: { executionHostId?: string | null; connectionId?: string | null } | null
}): ExecutionHostId {
  // Why: a selected folder group runs on its own host; the workspace target can still point at another project's host.
  const hostId = args.group
    ? (normalizeExecutionHostId(args.group.executionHostId) ??
      getConnectionExecutionHostId(args.group.connectionId))
    : (normalizeExecutionHostId(args.workspaceHostId) ?? LOCAL_EXECUTION_HOST_ID)
  return parseExecutionHostId(hostId)?.kind === 'ssh' ? LOCAL_EXECUTION_HOST_ID : hostId
}
