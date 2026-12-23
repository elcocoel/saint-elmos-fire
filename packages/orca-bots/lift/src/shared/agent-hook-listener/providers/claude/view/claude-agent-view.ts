// Lifted from: orca src/shared/agent-hook-listener/providers/claude/view/claude-agent-view.ts @ v1.4.315 (6aa3a2aeef65)
// Mode: verbatim
// Modifications: none
import { z } from 'zod'
import { lazyZodSchema } from '../../../../schema/lazy-zod-schema'

export {
  CLAUDE_AGENT_VIEW_COMMAND,
  CLAUDE_AGENT_VIEW_PATH,
  CLAUDE_AGENT_VIEW_PLUGIN,
  CLAUDE_AGENT_VIEW_RELAY_METHOD,
  CLAUDE_AGENT_VIEW_SHORTCUTS,
  CLAUDE_AGENT_VIEW_SUBSCRIBE,
  normalizeClaudeAgentViewChord,
  type ClaudeAgentViewResult,
  type ClaudeAgentViewSettings
} from './claude-agent-view-constants'

export const ClaudeAgentViewObservation = lazyZodSchema(() =>
  z.object({
    agentId: z.string().min(1).max(256).optional(),
    revision: z.number().int().nonnegative()
  })
)
export const ClaudeAgentViewSnapshot = lazyZodSchema(() =>
  z.array(
    z.object({
      paneKey: z.string(),
      sessionId: z.string(),
      agentId: z.string().optional()
    })
  )
)
export type ClaudeAgentViewSnapshot = z.infer<typeof ClaudeAgentViewSnapshot>
