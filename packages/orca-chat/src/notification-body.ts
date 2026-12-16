// A needs-input alert's body, as Orca 1.4.309 writes it for a native chat: the question the chat waits on, as plain
// text and at most 180 characters (src/main/ipc/notifications/notification-options.ts buildAgentPendingBody, fed by
// agent-turn-notification-fields.ts agentSessionPendingQuestionFields from the chat's awaitsBlockingQuestion.text,
// structured-attention-dispatch.ts:246-248). Fire keeps its own title.
//
// Orca's leaf functions run as copied (markdownPlainText, sliceAtCodeUnitLimit, formatAgentTypeLabel). The few lines
// around them are ported from notification-options.ts: its whole file also reaches the failure sentences and their
// schemas (73 KB in the page's shell chunk) that a question's body never uses. The lifted file stays as the oracle:
// tests/notification-body-parity.test.ts runs both on the same inputs.
//
// Changes from Orca: Fire's event names only the question and the chat's agent (no tool, reply or failure facts), so
// without a question there is no Orca body here and Fire's page keeps its own (the chat's title).
import { formatAgentTypeLabel } from '../lift/src/shared/agent-status/presentation/agent-type-label'
import { markdownPlainText } from '../lift/src/shared/markdown/markdown-plain-text'
import { sliceAtCodeUnitLimit } from '../lift/src/shared/text/surrogate-safe-text-slice'

// notification-options.ts:17-21 (the title's 80 is not used here)
const NOTIFICATION_AGENT_LABEL_MAX_LENGTH = 40
const NOTIFICATION_BODY_PREVIEW_MAX_LENGTH = 180
const NOTIFICATION_MARKDOWN_SCAN_LIMIT = 4_096

// notification-options.ts normalizeNotificationText (:288-293)
function normalizeNotificationText(value: string | null | undefined, maxLength: number): string {
  const normalized = value?.replace(/\s+/g, ' ').trim() ?? ''
  return normalized.length <= maxLength
    ? normalized
    : `${sliceAtCodeUnitLimit(normalized, maxLength - 1)}…`
}

/** Orca's body for a chat of `agent` that waits on `question`; null when there is no question to name. */
export function pendingQuestionNotificationBody(question: string | null | undefined, agent?: string | null): string | null {
  // buildAgentPendingBody, its question arm (:218-226): no question, no Orca body.
  const raw = question?.trim()
  if (!raw) return null
  const body = normalizeNotificationText(
    markdownPlainText(sliceAtCodeUnitLimit(raw, NOTIFICATION_MARKDOWN_SCAN_LIMIT)),
    NOTIFICATION_BODY_PREVIEW_MAX_LENGTH
  )
  if (body) return body
  // A markup-only question: buildAgentTaskCompleteNotificationOptions' fallback body (:96-118), for a blocked chat
  // formatAgentNotificationStatusText's 'needs input' (:123-128).
  const agentLabel = formatAgentTypeLabel(normalizeNotificationText(agent, NOTIFICATION_AGENT_LABEL_MAX_LENGTH), 'Agent')
  return `${agentLabel} needs input.`
}
