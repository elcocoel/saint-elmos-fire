// Fire shim at the boundary of: orca src/renderer/src/lib/bot-hosts.ts
// Mode: shim
// Modifications: Orca's file also reaches each host over the runtime RPC layer (botHostTarget, forEachBotHost) and holds a
// React hook. The carried inbox (activity-inbox.ts) reads botRefKey only; the shim holds it and its types as Orca's file
// has them (lines 13-21).
import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'

export type BotOnHost = { readonly hostId: ExecutionHostId }

export type BotRef = BotOnHost & { readonly id: string }

/** A key for maps of bots across hosts: the same id on two hosts is two bots. */
export function botRefKey(bot: BotRef): string {
  return `${bot.hostId}\u0000${bot.id}`
}
