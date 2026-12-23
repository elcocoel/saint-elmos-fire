// Lifted from: orca src/shared/agent-session/journal/agent-session-journal-free-text-input-schema.ts @ v1.4.315 (6aa3a2aeef65)
// Mode: verbatim
// Modifications: none
import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

/** Under agent-session-journal-schemas.ts's rules: extend with keys, never tighten. */
export const FreeTextInput = lazyZodSchema(() =>
  z.object({
    allowEmpty: z.boolean().optional(),
    multiline: z.boolean().optional(),
    initialValue: z.string().optional(),
    placeholder: z.string().optional(),
    typedValue: z.literal(true).optional()
  })
)
