// Lifted from: orca src/shared/bots/bot-cancelled-waits.ts @ v1.4.315 (6aa3a2aeef65)
// Mode: verbatim
// Modifications: none
// Waits cancelled before they ended, kept on the bot so a wait's chat card can say so after a reload.
import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

export const BotCancelledWaitSchema = lazyZodSchema(() =>
  z.object({
    automationId: z.string().min(1).max(512),
    at: z.number()
  })
)

export type BotCancelledWait = z.infer<typeof BotCancelledWaitSchema>

/** Never trimmed: a cancelled wait's card would read Waiting again. One small entry per cancelled wait. */
export function withBotCancelledWait(
  cancelled: readonly BotCancelledWait[] | undefined,
  wait: BotCancelledWait
): BotCancelledWait[] {
  return [...(cancelled ?? []).filter((entry) => entry.automationId !== wait.automationId), wait]
}
