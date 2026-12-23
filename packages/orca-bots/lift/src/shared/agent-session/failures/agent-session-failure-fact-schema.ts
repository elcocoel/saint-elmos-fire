// Lifted from: orca src/shared/agent-session/failures/agent-session-failure-fact-schema.ts @ v1.4.315 (6aa3a2aeef65)
// Mode: verbatim
// Modifications: none
import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

/** Keep newer kinds/audiences/refusal details readable like row state; the fact reader drops anything it cannot place. */
export const AgentSessionFailureFactSchema = lazyZodSchema(() =>
  z.object({
    kind: z.string().min(1),
    detail: z.object({ text: z.string(), audience: z.string().min(1) }).optional(),
    refusal: z
      .object({ code: z.string().min(1), details: z.looseObject({}).optional() })
      .optional(),
    argumentProblem: z
      .object({ agent: z.string(), option: z.string(), problem: z.string() })
      .optional(),
    requestTimeout: z.looseObject({}).optional(),
    failedMcpServer: z.string().optional(),
    agentUpdate: z.string().max(64).optional(),
    agentSwitch: z.object({ toAgent: z.string(), cause: z.string() }).optional(),
    predictionPermissionDenied: z.literal(true).optional()
  })
)
