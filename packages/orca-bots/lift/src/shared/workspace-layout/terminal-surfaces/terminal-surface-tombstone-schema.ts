// Lifted from: orca src/shared/workspace-layout/terminal-surfaces/terminal-surface-tombstone-schema.ts @ v1.4.315 (6aa3a2aeef65)
// Mode: verbatim
// Modifications: none
import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

import { terminalTabIdSchema } from './terminal-tab-id-schema'

export const terminalSurfaceTombstoneSchema = lazyZodSchema(() =>
  z.object({
    worktreeId: z.string(),
    parentTabId: terminalTabIdSchema,
    leafId: z.string(),
    ptyId: z.string(),
    incarnationId: z.string().min(1).max(128),
    retiredAt: z.number().finite().nonnegative()
  })
)
