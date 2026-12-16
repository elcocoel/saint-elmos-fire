// Lifted from: orca src/shared/sidebar-list/feed/sidebar-temporal-snapshot.ts @ v1.4.310 (7c936cc5dd3f)
// Mode: verbatim
// Modifications: none
import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

/** Workspaces "Hide sleeping" keeps through a rebind gap; null while sleeping ones are shown. */
const RetentionSchema = lazyZodSchema(() =>
  z.object({
    retainedIds: z.array(z.string()),
    retentionDecidedAt: z.number()
  })
)

export const SidebarTemporalSnapshotSchema = lazyZodSchema(() =>
  z.object({
    revision: z.number(),
    /** The list session the window last began; null until one begins (a headless host). */
    sessionId: z.string().nullable(),
    retention: RetentionSchema.nullable()
  })
)

export type SidebarRetention = z.infer<typeof RetentionSchema>
export type SidebarTemporalSnapshot = z.infer<typeof SidebarTemporalSnapshotSchema>
