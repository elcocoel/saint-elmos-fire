// Lifted from: orca src/shared/settings/provider-account-order-schema.ts @ v1.4.309 (6c21a7f1b26f)
// Mode: verbatim
// Modifications: none
import * as z from 'zod'
import type { OrderedAccountProvider } from '../agent-accounts/provider-account-order'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

export const ProviderAccountOrderSchema = lazyZodSchema(() =>
  z.object({
    claude: z.array(z.string()).optional(),
    codex: z.array(z.string()).optional()
  } satisfies Record<OrderedAccountProvider, z.ZodType>)
)

export const ProviderAccountOrderUpdateSchema = lazyZodSchema(() =>
  ProviderAccountOrderSchema.strict()
)
