// Fire shim at the boundary of: orca src/renderer/src/lib/bot-catalog-snapshot.ts
// Mode: shim
// Modifications: Orca's bot catalog is a window store over every host's bots.list, its Needs you counts and the hosts'
// live state (its imports reach the runtime RPC layer and the host catalog). The carried inbox (activity-inbox.ts) reads
// the functions below; here they read the catalog Fire sets from its own reads with setBotCatalog (packages/orca-sidebar/
// src/inbox-view.ts), each with Orca's signature and meaning. Needs you counts are those of a host's last list read;
// none set reads null, as Orca's does before its first read lands.
import type { Bot } from '../../../shared/bot-types'
import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'

export type BotHostState = 'live' | 'connecting' | 'offline'

type HostEntry = {
  state: BotHostState
  listed: 'read' | 'pending'
  bots: readonly Bot[]
  needsYou?: { counts: Record<string, number>; othersLast?: Record<string, number> }
}

let hosts = new Map<ExecutionHostId, HostEntry>()
let flattened: readonly Bot[] = []
const listeners = new Set<() => void>()

/** Fire: the catalog as Fire's reads hold it, one entry per host. */
export function setBotCatalog(next: ReadonlyMap<ExecutionHostId, HostEntry>): void {
  hosts = new Map(next)
  flattened = [...hosts.values()].flatMap((entry) => entry.bots)
  for (const listener of listeners) listener()
}

const entryOf = (hostId: ExecutionHostId): HostEntry | undefined => hosts.get(hostId)

export function readBotHostListed(hostId: ExecutionHostId): boolean {
  return entryOf(hostId)?.listed === 'read'
}

export function readBotHostIds(): readonly ExecutionHostId[] {
  return [...hosts.keys()]
}

export function readBotHostState(hostId: ExecutionHostId): BotHostState | null {
  return entryOf(hostId)?.state ?? null
}

export function subscribeToBotChanges(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function readBots(): readonly Bot[] {
  return flattened
}

const NO_HOST_BOTS: readonly Bot[] = []

export function readHostBots(hostId: ExecutionHostId): readonly Bot[] {
  return entryOf(hostId)?.bots ?? NO_HOST_BOTS
}

export function readBotItemsNeedingOwner(bot: Pick<Bot, 'id'> & { hostId: ExecutionHostId }): number | null {
  const counts = entryOf(bot.hostId)?.needsYou?.counts
  return counts ? (counts[bot.id] ?? 0) : null
}

export function readBotNeedsYouOthersLast(bot: Pick<Bot, 'id' | 'hostId'>): number | null {
  const othersLast = entryOf(bot.hostId)?.needsYou?.othersLast
  return othersLast ? (othersLast[bot.id] ?? 0) : null
}
