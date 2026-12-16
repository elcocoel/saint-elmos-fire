// Ported from stablyai/orca @ ccd4592: src/renderer/src/components/native-chat/viewport/rail/use-native-chat-message-rail.ts
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes:
//   1. Orca reads row positions from its @tanstack/react-virtual window; Fire's transcript is plain DOM,
//      so the "virtual items" are the loaded user messages' rows ([data-rail-item]) measured against the
//      scroll element (their top in scrollTop's coordinates, and their height).
//   2. The items come from the pane's ItemView rows (buildNativeChatRailItems) and the reply preview from the
//      same rows (nativeChatRailReplyPreview); Orca passes slots and turn rows.
//   3. ALIGN_ARRIVED_PX is copied in (Orca: virtualization/use-native-chat-viewport-align.ts); the
//      ResizeObserver measures without flushSync (React 18 batches the two settings together anyway).
//   Everything else (settle the active tick 120 ms after scrolling, keep a clicked tick lit until it lands,
//   capacity from the pane's height, hide under 512 px) is Orca's.
import type * as React from 'react'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ItemView } from '@elmo/orca-client/companion-api'
import { findActiveNativeChatRailItem, type NativeChatRailVirtualItem } from './native-chat-active-rail-item'
import {
  buildNativeChatRailItems,
  mergeNativeChatRailOutline,
  NATIVE_CHAT_RAIL_ROOMY_TICKS,
  nativeChatRailReplyPreview,
  nativeChatRailTickCapacity,
  selectNativeChatRailTicks,
  type NativeChatRailItem,
  type NativeChatRailOutlineEntry
} from './native-chat-message-rail-items'

export const NATIVE_CHAT_RAIL_IDLE_MS = 120

/** Hide the rail in narrow panes where its preview would cover the transcript. */
export const NATIVE_CHAT_RAIL_MIN_WIDTH_PX = 512

/** Orca: virtualization/use-native-chat-viewport-align.ts. */
const ALIGN_ARRIVED_PX = 2

export type NativeChatMessageRailState = {
  ticks: readonly NativeChatRailItem[]
  items: readonly NativeChatRailItem[]
  activeId: string | null
  /** Light a tick now, ahead of the scroll that is taking the reader to it. */
  onActivate: (id: string) => void
  visible: boolean
  previewId: string | null
  focusId: string | null
  /** Keep the focused item’s tick mounted so arrow keys can reach unsampled messages. */
  onFocusItem: (id: string | null) => void
  /** Reply to the previewed turn, including streaming text; empty without a reply. */
  previewReply: string
  onPreview: (id: string | null) => void
}

/** The loaded user messages' rows, in scrollTop's coordinates (Fire's stand-in for Orca's virtual items). */
export function measureRailRows(
  element: HTMLElement,
  loaded: readonly NativeChatRailItem[]
): NativeChatRailVirtualItem[] {
  const top = element.getBoundingClientRect().top - element.scrollTop
  const rows: NativeChatRailVirtualItem[] = []
  for (const item of loaded) {
    if (item.slotIndex === null) {
      continue
    }
    const row = element.querySelector<HTMLElement>(`[data-rail-item="${CSS.escape(item.id)}"]`)
    if (!row) {
      continue
    }
    const rect = row.getBoundingClientRect()
    rows.push({ index: item.slotIndex, start: rect.top - top, end: rect.bottom - top })
  }
  return spanRailTurns(rows, element.scrollHeight)
}

/** Orca's virtual items cover every row, replies included; Fire measures only the user messages' bubbles, so a
 *  fold inside a reply looked like a stale window and kept the old tick lit. Each row spans its whole turn: it
 *  ends where the next user message starts (the last one at the bottom of the transcript). */
export function spanRailTurns(
  rows: readonly NativeChatRailVirtualItem[],
  scrollHeight: number
): NativeChatRailVirtualItem[] {
  const ordered = [...rows].sort((a, b) => a.start - b.start)
  return ordered.map((row, i) => ({ ...row, end: Math.max(row.end, ordered[i + 1]?.start ?? scrollHeight) }))
}

export function useNativeChatMessageRail({
  scrollRef,
  loaded,
  outline = null
}: {
  scrollRef: React.RefObject<HTMLElement | null>
  /** The pane's loaded Orca items (ItemView), oldest first or in any order. */
  loaded: readonly ItemView[]
  /** User messages older than the loaded window; null when none are known. */
  outline?: readonly NativeChatRailOutlineEntry[] | null
}): NativeChatMessageRailState {
  const [activeId, setActiveId] = useState<string | null>(null)
  const [wideEnough, setWideEnough] = useState(true)
  const [maxTicks, setMaxTicks] = useState(NATIVE_CHAT_RAIL_ROOMY_TICKS)

  const previousItemsRef = useRef<readonly NativeChatRailItem[]>([])
  const loadedItems = useMemo(() => buildNativeChatRailItems(loaded, previousItemsRef.current), [loaded])
  // Written after commit so a discarded render cannot become the next one's baseline.
  useEffect(() => {
    previousItemsRef.current = loadedItems
  }, [loadedItems])
  const items = useMemo(() => mergeNativeChatRailOutline(outline, loadedItems), [outline, loadedItems])

  // Keep a clicked tick lit at its settled row offset; clamped jumps cannot place the row at the fold.
  const clickedRef = useRef<{ id: string; offset: number | null } | null>(null)

  const readActiveId = useCallback(() => {
    const element = scrollRef.current
    if (!element) {
      return
    }
    const ticks = previousItemsRef.current
    const virtualItems = measureRailRows(element, ticks)
    const clicked = clickedRef.current
    if (clicked !== null) {
      const top = element.scrollTop
      const slotIndex = ticks.find((item) => item.id === clicked.id)?.slotIndex
      const row = virtualItems.find((item) => item.index === slotIndex)
      if (row && row.end > top && row.start < top + element.clientHeight) {
        if (clicked.offset == null) {
          clicked.offset = row.start - top
        }
        if (Math.abs(row.start - top - clicked.offset) <= ALIGN_ARRIVED_PX) {
          return
        }
      }
      clickedRef.current = null
    }
    setActiveId((previous) =>
      findActiveNativeChatRailItem({
        slots: ticks.map(() => ({ turnKey: undefined })),
        ticks,
        virtualItems,
        scrollTop: element.scrollTop,
        clientHeight: element.clientHeight,
        scrollHeight: element.scrollHeight,
        previousActiveId: previous
      })
    )
  }, [scrollRef])

  const idleTimerRef = useRef<number | null>(null)
  const scheduleRead = useCallback(() => {
    if (idleTimerRef.current !== null) {
      window.clearTimeout(idleTimerRef.current)
    }
    idleTimerRef.current = window.setTimeout(() => {
      idleTimerRef.current = null
      readActiveId()
    }, NATIVE_CHAT_RAIL_IDLE_MS)
  }, [readActiveId])

  useEffect(() => {
    const element = scrollRef.current
    if (!element) {
      return
    }
    scheduleRead()
    element.addEventListener('scroll', scheduleRead, { passive: true })
    return () => {
      element.removeEventListener('scroll', scheduleRead)
      if (idleTimerRef.current !== null) {
        window.clearTimeout(idleTimerRef.current)
        idleTimerRef.current = null
      }
    }
  }, [scheduleRead, scrollRef])

  // Prompt changes need a read without waiting for scroll; in-flight jumps wait until settled.
  useEffect(() => {
    if (clickedRef.current?.offset !== null) {
      scheduleRead()
    }
  }, [items, scheduleRead])

  useLayoutEffect(() => {
    const element = scrollRef.current
    if (!element || typeof ResizeObserver === 'undefined') {
      return
    }
    const measure = (): void => {
      setWideEnough(element.clientWidth >= NATIVE_CHAT_RAIL_MIN_WIDTH_PX)
      setMaxTicks(nativeChatRailTickCapacity(element.clientHeight))
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [scrollRef])

  const [previewId, setPreviewId] = useState<string | null>(null)
  const [focusId, setFocusId] = useState<string | null>(null)
  const ticks = useMemo(
    () => selectNativeChatRailTicks({ items, keepIds: [activeId, focusId, previewId], maxTicks }),
    [items, activeId, focusId, previewId, maxTicks]
  )
  // Jumps that do not move the view fire no scroll event; schedule their landing read here.
  const onActivate = useCallback(
    (id: string) => {
      clickedRef.current = { id, offset: null }
      setActiveId(id)
      scheduleRead()
    },
    [scheduleRead]
  )
  const previewReply = previewId === null ? '' : nativeChatRailReplyPreview(loaded, items, previewId)

  return useMemo(
    () => ({
      ticks,
      items,
      activeId,
      onActivate,
      visible: wideEnough && items.length > 0,
      previewId,
      previewReply,
      onPreview: setPreviewId,
      focusId,
      onFocusItem: setFocusId
    }),
    [ticks, items, activeId, onActivate, wideEnough, previewId, previewReply, focusId]
  )
}
