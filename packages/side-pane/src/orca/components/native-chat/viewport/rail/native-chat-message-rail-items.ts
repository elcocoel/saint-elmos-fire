// Ported from stablyai/orca @ ccd4592:
//   src/renderer/src/components/native-chat/viewport/rail/native-chat-message-rail-items.ts
//   (and, for the reply preview, assistantReplyProse / truncateOutlinePreview from
//   src/shared/agent-session/agent-session-conversation-outline.ts)
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes:
//   1. Items are built from Fire's ItemView rows (the pane's loaded Orca items) instead of Orca's
//      virtualizer slots: one per user message, `slotIndex` its order among the loaded ones (null for an
//      outline entry older than the loaded window). The preview text is the message's text, whitespace
//      collapsed; images are counted from Orca's own blocks (ItemView.orca.body.blocks).
//   2. The reply preview reads the pane's items: the last assistant message of the message's turn (or,
//      with no turn, the assistant text before the next user message), as Orca's assistantReplyProse
//      words it (code fences, rules and markdown markers dropped, cut to 200 characters); an outline
//      entry's own reply is the fallback, as in Orca.
//   3. The words leave out the note of a thing the person pointed at (`railWords`).
//   4. Capacity, outline merge and tick sampling are Orca's code unchanged.
import type { ItemView } from '@elmo/orca-client/companion-api'

/** Ticks up to this count sit at the roomy pitch; past it they pack tight. */
export const NATIVE_CHAT_RAIL_ROOMY_TICKS = 20
/** The tight pitch as the rail draws it: a 3px tick inside `py-0.5`. */
const RAIL_TIGHT_PITCH_PX = 7
const RAIL_VIEWPORT_SHARE = 0.7
/** Cap previews on the host because the rail hides prose beyond two lines (Orca). */
export const OUTLINE_PREVIEW_MAX_CHARS = 200

/** Fit ticks within the viewport share before sampling; never shrink below roomy capacity. */
export function nativeChatRailTickCapacity(viewportHeight: number): number {
  return Math.max(
    NATIVE_CHAT_RAIL_ROOMY_TICKS,
    Math.floor((viewportHeight * RAIL_VIEWPORT_SHARE) / RAIL_TIGHT_PITCH_PX)
  )
}

export type NativeChatRailItem = {
  id: string
  /** Order among the loaded user messages, or null for unloaded outline-only history. */
  slotIndex: number | null
  /** Preview prose, whitespace collapsed. Empty when the message is images only. */
  text: string
  hasImages: boolean
  /** The host's preview of the agent's reply, on an outline item only. */
  reply?: string
  /** On an outline item that did not open its turn: the message that did. */
  turnKey?: string
  /** Journal position, for paging older history in (Fire). */
  sequence?: number
}

/** A user message older than the loaded window, oldest first. */
export type NativeChatRailOutlineEntry = {
  id: string
  text: string
  hasImages: boolean
  reply?: string
  turnKey?: string
  sequence?: number
}

function sequenceOf(item: ItemView): number {
  return typeof item.sequence === 'number' ? item.sequence : 0
}

function imageCountOf(item: ItemView): number {
  const blocks = (item as { orca?: { body?: { blocks?: unknown } } }).orca?.body?.blocks
  return Array.isArray(blocks) ? blocks.filter((block) => (block as { type?: unknown })?.type === 'image-ref').length : 0
}

/** A message's words on the rail. What the person pointed at on a page is a picture there, as in the transcript
 *  (withoutPointedNotes); a preview comes cut short and on one line, so the note's opening words mark it. */
export function railWords(text: string, hasImages: boolean): string {
  const line = text.replace(/\s+/g, ' ').trim()
  return hasImages ? line.replace(/(?:^| )Attached browser context from .*$/, '') : line
}

function isUserMessage(item: ItemView): boolean {
  return item.kind === 'message' && item.role === 'user'
}

/** Cuts on a code-point boundary so a clipped emoji never leaves a lone surrogate (Orca). */
export function truncateOutlinePreview(text: string, maxChars: number): string {
  if (text.length <= maxChars) {
    return text
  }
  const last = text.charCodeAt(maxChars - 1)
  const end = last >= 0xd800 && last <= 0xdbff ? maxChars - 1 : maxChars
  return text.slice(0, end).trimEnd()
}

/** An assistant message as preview prose (Orca's assistantReplyProse over plain text). */
export function assistantReplyProse(markdown: string): string {
  const lines: string[] = []
  let length = 0
  let fenced = false
  for (const raw of markdown.split('\n')) {
    const line = raw.trim()
    if (line.startsWith('```')) {
      fenced = !fenced
      continue
    }
    if (fenced) {
      continue
    }
    const plain = line
      .replace(/^(?:[#>]+|[-*+]|\d+[.)])\s+/, '')
      .replace(/\*\*|`/g, '')
      .replace(/\s+/g, ' ')
      .trim()
    if (!/[\p{L}\p{N}]/u.test(plain)) {
      continue
    }
    lines.push(plain)
    length += plain.length + 1
    if (length > OUTLINE_PREVIEW_MAX_CHARS) {
      break
    }
  }
  return truncateOutlinePreview(lines.join(' '), OUTLINE_PREVIEW_MAX_CHARS)
}

/** The reply to one user message among the pane's items; the outline item's own reply otherwise. */
export function nativeChatRailReplyPreview(
  loaded: readonly ItemView[],
  items: readonly NativeChatRailItem[],
  id: string
): string {
  const ordered = [...loaded].sort((a, b) => sequenceOf(a) - sequenceOf(b))
  const at = ordered.findIndex((item) => item.itemId === id)
  if (at !== -1) {
    const turn = ordered[at].turnItemId
    let reply = ''
    for (let index = at + 1; index < ordered.length; index += 1) {
      const next = ordered[index]
      if (isUserMessage(next) && (!turn || next.turnItemId !== turn)) {
        break
      }
      if (next.kind === 'message' && next.role === 'assistant' && (!turn || next.turnItemId === turn || !next.turnItemId)) {
        const prose = assistantReplyProse(next.text ?? '')
        if (prose) {
          reply = prose
        }
      }
    }
    if (reply) {
      return reply
    }
  }
  return items.find((candidate) => candidate.id === id)?.reply ?? ''
}

export function buildNativeChatRailItems(
  loaded: readonly ItemView[],
  previous: readonly NativeChatRailItem[] = []
): readonly NativeChatRailItem[] {
  const items: NativeChatRailItem[] = []
  const users = loaded.filter(isUserMessage).sort((a, b) => sequenceOf(a) - sequenceOf(b))
  for (const [slotIndex, message] of users.entries()) {
    const hasImages = imageCountOf(message) > 0
    const text = railWords(message.text ?? '', hasImages)
    const prior = previous[items.length]
    items.push(
      prior?.id === message.itemId &&
        prior.slotIndex === slotIndex &&
        prior.text === text &&
        prior.hasImages === hasImages
        ? prior
        : { id: message.itemId, slotIndex, text, hasImages, sequence: sequenceOf(message) }
    )
  }
  return items.length === previous.length && items.every((item, index) => item === previous[index])
    ? previous
    : items
}

/** Merge outline then loaded items, replacing outline copies with jump-capable slot identities. */
export function mergeNativeChatRailOutline(
  outline: readonly NativeChatRailOutlineEntry[] | null,
  loaded: readonly NativeChatRailItem[]
): readonly NativeChatRailItem[] {
  if (!outline || outline.length === 0) {
    return loaded
  }
  const loadedIds = new Set(loaded.map((item) => item.id))
  const unloaded: NativeChatRailItem[] = []
  for (const entry of outline) {
    if (!loadedIds.has(entry.id)) {
      unloaded.push({ ...entry, slotIndex: null })
    }
  }
  return unloaded.length === 0 ? loaded : [...unloaded, ...loaded]
}

/** Sample evenly while keeping both ends, the active tick and every focused/previewed tick. */
export function selectNativeChatRailTicks({
  items,
  keepIds = [],
  maxTicks = NATIVE_CHAT_RAIL_ROOMY_TICKS
}: {
  items: readonly NativeChatRailItem[]
  keepIds?: readonly (string | null)[]
  maxTicks?: number
}): readonly NativeChatRailItem[] {
  if (items.length <= maxTicks) {
    return items
  }

  const maxIndex = items.length - 1
  const sampled = new Set<number>()
  for (let slot = 0; slot < maxTicks; slot += 1) {
    sampled.add(Math.round((slot * maxIndex) / (maxTicks - 1)))
  }

  const kept = new Set<number>([0, maxIndex])
  for (const id of keepIds) {
    const index = id === null ? -1 : items.findIndex((item) => item.id === id)
    if (index >= 0) {
      kept.add(index)
    }
  }
  for (const keep of kept) {
    if (sampled.has(keep)) {
      continue
    }
    sampled.add(keep)
    // Evict only unkept interior neighbors so sampling cannot imply a false thread start/end.
    let evict: number | null = null
    let evictDistance = Number.POSITIVE_INFINITY
    for (const index of sampled) {
      const distance = Math.abs(index - keep)
      if (!kept.has(index) && distance < evictDistance) {
        evict = index
        evictDistance = distance
      }
    }
    if (evict !== null) {
      sampled.delete(evict)
    }
  }

  const ordered: NativeChatRailItem[] = []
  for (const index of Array.from(sampled).sort((left, right) => left - right)) {
    const item = items[index]
    if (item) {
      ordered.push(item)
    }
  }
  return ordered
}
