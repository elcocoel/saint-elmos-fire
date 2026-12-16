// Ported from stablyai/orca @ ccd4592: src/shared/agent-session-handoff-context.ts
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes:
//   1. Reads Fire's ItemView rows (the server's projection of Orca history, the transcript the page
//      already holds) instead of Orca's NativeChatMessage blocks: each message item is one text block, and
//      each tool-call item is one call carrying its input summary. Tool output never reaches the page, so a
//      call has no result part. Reasoning is skipped, as in Orca.
//   2. Image references, visual-directive stripping, worker-transcript fallbacks and queued/unsent marks
//      are not ported: none of them reach the page.
//   3. Everything else is Orca's: the budgets, the order (latest user and assistant message first, then
//      newest first), the head-and-tail excerpts and the omission markers.
import type { ItemView } from '@elmo/orca-client/companion-api'
import { sliceAtCodeUnitLimit } from '@elmo/ui/orca/shared/surrogate-safe-text-slice'
import { MAX_CONTEXT_CHARS } from './agent-session/requests/agent-session-context-budget'

const MAX_TOOL_CHARS = 8_000
const MAX_MESSAGE_CHARS = 8_000
const MAX_TOOL_INPUT_CHARS = 1_000
const MIN_ENTRY_CHARS = 256
const OMISSION_MARKER = '[Orca: some saved chat messages or tool details omitted from this excerpt]'
const SHORTENING_MARKER = '\n[Orca: middle omitted]\n'

type ContextEntry = { messageIndex: number; blockIndex: number; text: string }
type ConversationMessage = { messageIndex: number; role: string; entries: ContextEntry[] }

function ordered(items: readonly ItemView[]): ItemView[] {
  return [...items].sort((a, b) => (a.sequence ?? 0) - (b.sequence ?? 0))
}

/** Budget conversation messages separately from tool evidence, then restore transcript order. */
export function buildAgentSessionHandoffContext(items: readonly ItemView[]): string {
  const messages = ordered(items)
  const tools = selectToolEvidence(messages)
  const entries: ContextEntry[] = [...tools.entries]
  let remaining = MAX_CONTEXT_CHARS - contextEntryChars(entries) - OMISSION_MARKER.length - 2
  let omitted = false
  for (const candidate of prioritizeConversation(messages)) {
    if (remaining < MIN_ENTRY_CHARS) {
      omitted = true
      break
    }
    const limit = Math.min(MAX_MESSAGE_CHARS, remaining) - 2
    const selected = excerptConversation(candidate.entries, limit)
    entries.push(...selected.entries)
    remaining -= contextEntryChars(selected.entries)
    omitted ||= selected.shortened
  }

  entries.sort(
    (left, right) => left.messageIndex - right.messageIndex || left.blockIndex - right.blockIndex
  )
  if (!entries.length) {
    return ''
  }
  return [
    ...(omitted || tools.omitted ? [OMISSION_MARKER] : []),
    ...entries.map((entry) => entry.text)
  ].join('\n\n')
}

function contextEntryChars(entries: readonly { text: string }[]): number {
  return entries.reduce((chars, entry) => chars + entry.text.length + 2, 0)
}

function prioritizeConversation(messages: readonly ItemView[]): ConversationMessage[] {
  const candidates = messages.flatMap((message, messageIndex) => {
    if (message.kind !== 'message' || (message.role !== 'user' && message.role !== 'assistant')) {
      return []
    }
    const text = message.text ?? ''
    if (!text.trim()) {
      return []
    }
    return [{ messageIndex, role: message.role, entries: [{ messageIndex, blockIndex: 0, text: `[${message.role}] ${text}` }] }]
  })
  const latestUser = candidates.findLast(({ role }) => role === 'user')
  const latestAssistant = candidates.findLast(({ role }) => role === 'assistant')
  const priority = (candidate: ConversationMessage): number =>
    candidate === latestUser || candidate === latestAssistant ? 0 : 1
  return candidates.sort(
    (left, right) => priority(left) - priority(right) || right.messageIndex - left.messageIndex
  )
}

function selectToolEvidence(messages: readonly ItemView[]): { entries: ContextEntry[]; omitted: boolean } {
  const entries: ContextEntry[] = []
  let remaining = MAX_TOOL_CHARS
  let omitted = false
  for (let messageIndex = messages.length - 1; messageIndex >= 0; messageIndex--) {
    const item = messages[messageIndex]
    if (item.kind !== 'tool-call' || !item.tool) {
      continue
    }
    if (remaining < MIN_ENTRY_CHARS) {
      return { entries, omitted: true }
    }
    const name = item.tool.name ?? 'tool'
    const state = item.tool.state ?? ''
    let text = `[tool ${excerpt(name, 100)}${state ? ` ${state}` : ''} input preview] `
    const value = item.tool.summary ?? ''
    const preview = excerpt(value, Math.min(MAX_TOOL_INPUT_CHARS, Math.max(0, remaining - text.length - 2)))
    text += preview
    omitted ||= preview !== value || excerpt(name, 100) !== name
    entries.push({ messageIndex, blockIndex: 0, text })
    remaining -= text.length + 2
  }
  return { entries, omitted }
}

function excerptConversation(
  entries: readonly ContextEntry[],
  maxChars: number
): { entries: readonly ContextEntry[]; shortened: boolean } {
  const text = entries.map((entry) => entry.text).join('\n\n')
  if (text.length <= maxChars) {
    return { entries, shortened: false }
  }
  // Keep block positions so tool evidence stays between the surrounding prose.
  const { headEnd, tailStart } = excerptBounds(text, maxChars - 2)
  const head = sliceConversation(entries, 0, headEnd)
  const tail = sliceConversation(entries, tailStart, text.length)
  const lastHead = head.at(-1)
  if (lastHead) {
    lastHead.text += SHORTENING_MARKER
  }
  return { entries: [...head, ...tail], shortened: true }
}

function sliceConversation(entries: readonly ContextEntry[], start: number, end: number): ContextEntry[] {
  let offset = 0
  return entries.flatMap((entry) => {
    const text = entry.text.slice(Math.max(0, start - offset), Math.max(0, end - offset))
    offset += entry.text.length + 2
    return text ? [{ ...entry, text }] : []
  })
}

function excerpt(value: string, maxChars: number): string {
  if (value.length <= maxChars) {
    return value
  }
  if (maxChars < SHORTENING_MARKER.length) {
    return sliceAtCodeUnitLimit(value, maxChars)
  }
  const { headEnd, tailStart } = excerptBounds(value, maxChars)
  return value.slice(0, headEnd) + SHORTENING_MARKER + value.slice(tailStart)
}

function excerptBounds(value: string, maxChars: number): { headEnd: number; tailStart: number } {
  const available = Math.max(0, maxChars - SHORTENING_MARKER.length)
  const headEnd = sliceAtCodeUnitLimit(value, Math.ceil(available / 2)).length
  let tailStart = value.length - Math.floor(available / 2)
  const code = value.charCodeAt(tailStart)
  if (code >= 0xdc00 && code <= 0xdfff) {
    tailStart++
  }
  return { headEnd, tailStart }
}
