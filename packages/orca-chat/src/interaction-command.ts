// `/plan` (and Codex's `/default`) at the head of a send, as Orca 1.4.309 reads it.
// The parser is Orca's, lifted verbatim: src/shared/agent-session/options/permissions/agent-session-interaction-mode.ts
//   (parseAgentSessionInteractionCommand, agentSessionInteractionCommand).
// Ported glue: src/renderer/src/components/native-chat/composer/submit/native-chat-structured-composer-dispatch.ts
//   :53-74 (classifyNativeChatStructuredSubmission: only on a chat whose options offer interactionMode; a prompt after
//   the command makes an interaction prefix) and :124-136 (the mode is set, confirmed, before the prompt is sent);
//   src/shared/agent-session/view/structured-agent-session-composer.ts :204-213 (the exact command sets the mode only).
import {
  agentSessionInteractionCommand,
  parseAgentSessionInteractionCommand,
  type AgentSessionInteractionCommand
} from '../lift/src/shared/agent-session/options/permissions/agent-session-interaction-mode'

export { agentSessionInteractionCommand, parseAgentSessionInteractionCommand }
export type { AgentSessionInteractionCommand }

/** What a send starting with an interaction-mode command does, on a chat that offers the mode; null otherwise:
 *  `mode` alone sets it, `prompt` set sends those words once the mode is set. */
export function interactionSend(
  agent: string,
  text: string,
  offersInteractionMode: boolean
): { mode: 'plan' | 'default'; prompt: string | null } | null {
  if (!offersInteractionMode) return null
  const exact = agentSessionInteractionCommand(agent, text)
  if (exact !== null) return { mode: exact, prompt: null }
  const parsed = parseAgentSessionInteractionCommand(agent, text)
  return parsed !== null && parsed.prompt !== '' ? { mode: parsed.mode, prompt: parsed.prompt } : null
}
