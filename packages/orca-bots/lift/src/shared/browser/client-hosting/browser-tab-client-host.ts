// Lifted from: orca src/shared/browser/client-hosting/browser-tab-client-host.ts @ v1.4.315 (6aa3a2aeef65)
// Mode: verbatim
// Modifications: none
import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

/** A server browser tab whose page runs on one paired desktop, not on the server. */
export type BrowserTabClientHost = {
  /** The hosting desktop's persisted identity; it survives restart and re-pair. */
  browserHostClientId: string
  /** Its pairing on this server, kept only so unpairing removes the tab. */
  pairedDeviceId?: string
  /** That desktop's own tab, which the server never opened: only that desktop draws it. */
  desktopOnly?: true
  /** Last written or re-adopted; a record unrefreshed for 30 days is dropped at restore. */
  savedAt: number
}

export const browserTabClientHostSchema: z.ZodType<BrowserTabClientHost> = lazyZodSchema(() =>
  z.object({
    browserHostClientId: z.string().min(1).max(256),
    pairedDeviceId: z.string().min(1).max(256).optional(),
    desktopOnly: z.literal(true).optional(),
    savedAt: z.number().int().nonnegative()
  })
)
