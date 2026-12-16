// Lifted from: orca src/shared/workspace-layout/terminal-surfaces/terminal-tab-id-schema.ts @ v1.4.309 (6c21a7f1b26f)
// Mode: verbatim
// Modifications: none
import { z } from 'zod'

import { isValidTerminalTabId } from './terminal-tab-id'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

/** Share tab-ID validation between session and tombstone schemas. */
export const terminalTabIdSchema = lazyZodSchema(() =>
  z.string().min(1).refine(isValidTerminalTabId, 'terminal tab id must not contain ":"')
)
