// Lifted from: orca src/shared/sidebar-list/feed-facts/workspace-creations.ts @ v1.4.310 (7c936cc5dd3f)
// Mode: verbatim
// Modifications: none
import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

const WorkspaceCreationSchema = lazyZodSchema(() =>
  z.object({
    repoId: z.string(),
    /** Set after persistence, before announcement; readers listing this workspace replace its creation without a gap or duplicate. */
    worktreeId: z.string().optional()
  })
)

/** Host-running creations by creationId; window preflight stays in its pending layer. */
export const WorkspaceCreationsSnapshotSchema = lazyZodSchema(() =>
  z.object({
    revision: z.number(),
    creations: z.record(z.string(), WorkspaceCreationSchema)
  })
)

export type WorkspaceCreation = z.infer<typeof WorkspaceCreationSchema>
export type WorkspaceCreationsSnapshot = z.infer<typeof WorkspaceCreationsSnapshotSchema>
