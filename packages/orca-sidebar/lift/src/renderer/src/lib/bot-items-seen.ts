// Fire shim at the boundary of: orca src/renderer/src/lib/bot-items-seen.ts
// Mode: shim
// Modifications: Orca's file keeps this window's own seen marks on top of each bot's host mark (`itemsSeen`) and writes
// them to the host. Fire's window marks nothing seen, so a bot's seen mark is its host's (Orca's readBotItemsSeen with no
// window mark: Math.max(bot.itemsSeen ?? 0, 0)), and its clear of every item is its host's too (readBotItemsCleared with no
// window clear: Math.max(bot.itemsCleared ?? 0, 0)). The carried inbox reads these functions.
import type { Bot } from '../../../shared/bot-types'

export function subscribeBotItemsSeen(_listener: () => void): () => void {
  return () => {}
}

export function readBotItemsSeen(bot: Pick<Bot, 'id' | 'hostId' | 'itemsSeen'>): number {
  return Math.max(bot.itemsSeen ?? 0, 0)
}

export function readBotItemsCleared(bot: Pick<Bot, 'id' | 'hostId' | 'itemsCleared'>): number {
  return Math.max(bot.itemsCleared ?? 0, 0)
}
