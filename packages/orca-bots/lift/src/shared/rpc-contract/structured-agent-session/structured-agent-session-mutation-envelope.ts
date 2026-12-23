// Lifted from: orca src/shared/rpc-contract/structured-agent-session/structured-agent-session-mutation-envelope.ts @ v1.4.315 (6aa3a2aeef65)
// Mode: verbatim
// Modifications: none
import { Identifier, SessionId } from './structured-agent-session-identifiers'
import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

export const MutationEnvelope = lazyZodSchema(() =>
  z
    .object({
      sessionId: SessionId,
      clientOperationId: Identifier('Invalid client operation id'),
      /** Null is the "must not exist yet" case; every other call fences. */
      expectedRuntimeFence: z.number().int().positive().nullable(),
      payloadFingerprint: z
        .string()
        .regex(/^[0-9a-f]{64}$/, 'Payload fingerprint must be a sha256 hex digest')
    })
    .strict()
)
