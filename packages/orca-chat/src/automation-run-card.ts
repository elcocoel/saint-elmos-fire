// A queued automation run on a chat's queue, as Orca 1.4.309 draws it.
// Ported glue, with the lifted readers doing the work:
//   src/shared/agent-session/view/structured-agent-session-queued-cards.ts :172-186 (a queued automation run reads as
//     its automation: `run?.automation.name` is the card's displayText), :193 (`notEditable` when
//     queuedMessageEditableText(body) is null) and :211 (`automationRun: true`).
//   src/shared/native-chat/input/queued-messages/queued-message-edit.ts :43-55 (lifted verbatim: a command, an
//     automation's run, or a block an edit cannot carry over unchanged is not editable).
import { readAutomationRunMessage } from '../lift/src/shared/automations/automation-run-message'
import { queuedMessageEditableText } from '../lift/src/shared/native-chat/input/queued-messages/queued-message-edit'

export { readAutomationRunMessage, queuedMessageEditableText }

type QueuedBody = { origin?: unknown; automationRun?: unknown; command?: unknown; blocks?: readonly { type: string }[] }

/** The automation's name when the queued message is an automation's run Orca recorded, else null. */
export function queuedAutomationRunName(body: QueuedBody): string | null {
  if (body.origin !== 'automation-run') return null
  return readAutomationRunMessage(body.automationRun)?.automation.name ?? null
}

/** The text an in-place edit starts from, or null when Orca refuses the edit (queuedMessageEditableText). */
export function queuedMessageEditText(body: QueuedBody): string | null {
  return queuedMessageEditableText({ ...body, blocks: body.blocks ?? [] } as Parameters<typeof queuedMessageEditableText>[0])
}

/** Orca offers no Edit on this queued message: a command, an automation's run, or a block an edit can't carry. */
export function queuedMessageNotEditable(body: QueuedBody): boolean {
  return queuedMessageEditText(body) === null
}
