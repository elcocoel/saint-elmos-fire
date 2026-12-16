// Lifted from: orca src/shared/agent-session/journal/agent-session-journal-tool-metadata-schema.ts @ v1.4.309 (6c21a7f1b26f)
// Mode: verbatim
// Modifications: none
import * as z from 'zod'

/** Under agent-session-journal-schemas.ts's rules: what a tool call's block and row both carry. */
export const toolMetadataFields = () => ({
  mcpIdentity: z.object({ server: z.string(), tool: z.string() }).optional(),
  exitCode: z.number().int().optional(),
  durationMs: z.number().nonnegative().optional(),
  webSearchResults: z.array(z.object({ title: z.string(), url: z.string() })).optional(),
  outputImagePaths: z.array(z.string()).optional()
})
