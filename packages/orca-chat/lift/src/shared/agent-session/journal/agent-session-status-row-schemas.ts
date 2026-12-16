// Lifted from: orca src/shared/agent-session/journal/agent-session-status-row-schemas.ts @ v1.4.309 (6c21a7f1b26f)
// Mode: verbatim
// Modifications: none
import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

export const AgentJournalHarnessSwitchSchema = lazyZodSchema(() =>
  z.object({
    fromAgent: z.string().min(1),
    toAgent: z.string().min(1),
    toModel: z.string().min(1).optional()
  })
)

/** The context sizes a compaction row reports, when its provider reported them. */
export const AgentJournalCompactionTokensSchema = lazyZodSchema(() =>
  z.object({
    tokensBefore: z.number().int().positive().optional(),
    tokensAfter: z.number().int().positive().optional(),
    idle: z.literal(true).optional()
  })
)
