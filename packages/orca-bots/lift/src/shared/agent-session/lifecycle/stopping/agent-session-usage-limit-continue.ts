// Lifted from: orca src/shared/agent-session/lifecycle/stopping/agent-session-usage-limit-continue.ts @ v1.4.315 (6aa3a2aeef65)
// Mode: verbatim
// Modifications: none
import type { AgentSessionRecord } from '../agent-session-record'

export type UsageLimitContinueIdentity = { turnItemId: string; resetsAt: number }

export function isOptionalUsageLimitContinueCancel(
  value: unknown
): value is UsageLimitContinueIdentity | undefined {
  return (
    value === undefined ||
    (typeof value === 'object' &&
      value !== null &&
      'turnItemId' in value &&
      typeof value.turnItemId === 'string' &&
      value.turnItemId.length > 0 &&
      'resetsAt' in value &&
      typeof value.resetsAt === 'number' &&
      Number.isFinite(value.resetsAt))
  )
}

export function cancelAgentSessionUsageLimitContinue(
  record: AgentSessionRecord,
  cut: UsageLimitContinueIdentity
): AgentSessionRecord {
  return record.usageLimitContinueCancel?.turnItemId === cut.turnItemId &&
    record.usageLimitContinueCancel.resetsAt === cut.resetsAt
    ? record
    : { ...record, usageLimitContinueCancel: cut, updatedAt: Date.now() }
}

export function clearAgentSessionUsageLimitContinue(
  record: AgentSessionRecord,
  cut: UsageLimitContinueIdentity
): AgentSessionRecord {
  if (record.usageLimitContinueCancel?.turnItemId !== cut.turnItemId) {
    return record
  }
  const { usageLimitContinueCancel: _cleared, ...rest } = record
  return { ...rest, updatedAt: Date.now() }
}
