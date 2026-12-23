// Lifted from: orca src/shared/agent-session/journal/agent-session-journal-subagent-schema.ts @ v1.4.315 (6aa3a2aeef65)
// Mode: verbatim
// Modifications: none
import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

/** Keep lifecycle strings open so newer states do not make persisted rows malformed. */
export const SubagentEntry = lazyZodSchema(() =>
  z.object({
    id: z.string(),
    label: z.string(),
    state: z.string().min(1),
    tokens: z.number().optional(),
    startedAt: z.number().optional(),
    settledAt: z.number().optional(),
    earlierRunsMs: z.number().optional(),
    agentType: z.string().optional(),
    model: z.string().optional(),
    effort: z.string().optional(),
    operation: z.object({ toolName: z.string(), input: z.string().optional() }).optional(),
    lastMessage: z.string().optional()
  })
)
