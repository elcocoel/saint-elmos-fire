// Lifted from: orca src/shared/agent-session/view/structured-agent-session-owed-work.ts @ v1.4.310 (7c936cc5dd3f)
// Mode: verbatim
// Modifications: none
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../journal/agent-session-journal-types'
import { activeStructuredAgentSessionTurnId } from './structured-agent-session-live-turn'
import {
  isStructuredAgentSessionMainAgentWorking,
  type StructuredAgentSessionWorkScope
} from './structured-agent-session-main-agent-working'
import { agentSessionCurrentContextRows } from '../conversation-context/agent-session-context-clear'

/** Journal main-agent rule: running turn or unanswered send, including work hidden beneath an attention prompt. */
export function owesStructuredAgentSessionWork(
  items: readonly AgentJournalRenderItem[],
  submissions: readonly AgentJournalSubmission[],
  currentFence?: number | null,
  scope?: StructuredAgentSessionWorkScope
): boolean {
  const current = agentSessionCurrentContextRows(items, submissions)
  return isStructuredAgentSessionMainAgentWorking(
    activeStructuredAgentSessionTurnId(
      current.items,
      scope && ((item) => scope.isCurrentItem(item.itemId))
    ),
    current.submissions,
    currentFence,
    scope
  )
}
