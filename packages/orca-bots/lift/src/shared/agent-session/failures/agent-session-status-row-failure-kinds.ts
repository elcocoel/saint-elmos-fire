// Lifted from: orca src/shared/agent-session/failures/agent-session-status-row-failure-kinds.ts @ v1.4.315 (6aa3a2aeef65)
// Mode: verbatim
// Modifications: none
import type { AgentSessionFailureKind } from './agent-session-failure'

/** Kinds only a status row reports: none is ever why a message was not sent. */
export const STATUS_ROW_ONLY_FAILURE_KINDS = [
  'providerUnavailable',
  'providerSafetyStopped',
  'providerResponseFailed',
  'permissionCheckUnavailable',
  'compactionFailed',
  'compactionUnconfirmed',
  'cancelUnconfirmed',
  'stopRefused',
  'stopFailed',
  'backgroundTaskNotStopped',
  'answerUnconfirmed',
  'providerRetrying',
  'usageLimitReached',
  'previousExitUnverifiable',
  'sessionNotRestored',
  'sessionRestoredWithHistory',
  'sessionBackendChanged',
  'sessionReplacedForMcpServers'
] as const satisfies readonly AgentSessionFailureKind[]
