// Lifted from: orca src/shared/agent-session/journal/agent-session-journal-mcp-app-schema.ts @ v1.4.309 (6c21a7f1b26f)
// Mode: verbatim
// Modifications: none
import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

const mcpAppFields = () => ({
  server: z.string().min(1),
  tool: z.string().min(1),
  resourceUri: z.string().min(1),
  prefersBorder: z.boolean().optional()
})

/** Under agent-session-journal-schemas.ts's rules: a tool row's captured app, stored on its host. */
export const JournalMcpApp = lazyZodSchema(() =>
  z.object({
    ...mcpAppFields(),
    snapshotPath: z.string().min(1),
    documentPath: z.string().min(1)
  })
)

/** The same app on a tool-call block, named by its journal row. */
export const BlockMcpApp = lazyZodSchema(() =>
  z.object({ ...mcpAppFields(), itemId: z.string().min(1) })
)
