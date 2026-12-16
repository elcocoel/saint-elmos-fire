// Ported from stablyai/orca @ ccd4592: src/renderer/src/components/native-chat/viewport/rail/NativeChatMessageRail.tsx
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes:
//   1. The markup, the one tab stop with arrow / Home / End through every message, the wheel forwarded to
//      the transcript, the tick sizes (3px pills, lit wider) and the preview's content are Orca's.
//   2. Radix's HoverCard becomes Fire's own card on the overlay primitives (packages/ui/src/overlay.css:
//      .fm-overlay--card; the message in --type-item, the reply in --type-item-secondary), drawn inside the
//      rail beside the tick it previews (opens at once, closes 100 ms after the pointer leaves, as Orca's),
//      kept inside the pane.
//   3. Orca's Tailwind 4 classes (data-awake:, has-focus-visible:, data-[state=open]:) become plain CSS in
//      native-chat-message-rail.css with Fire's tokens; i18n strings are English.
import type * as React from 'react'
import { memo, useLayoutEffect, useRef, useState } from 'react'
import { NATIVE_CHAT_RAIL_ROOMY_TICKS, type NativeChatRailItem } from './native-chat-message-rail-items'
import type { NativeChatMessageRailState } from './use-native-chat-message-rail'

const WHEEL_DELTA_LINE = 1
const WHEEL_DELTA_PAGE = 2
/** Nominal line height for line-mode wheel deltas, which arrive as ~3 per notch. */
const WHEEL_LINE_PX = 16
/** Align the first preview line with its tick: the card's padding plus half a line. */
const PREVIEW_FIRST_LINE_PX = 24
const PREVIEW_CLOSE_DELAY_MS = 100

export function railItemLabel(item: NativeChatRailItem): string {
  if (item.text.length > 0) {
    return item.text
  }
  return item.hasImages ? 'Image attachment' : 'Message'
}

/** Where the card sits, and the reply it showed, latched on close. */
type NativeChatRailPreviewTarget = { id: string; top: number; reply: string }

function railKeyStep(key: string, index: number, count: number): number | null {
  if (key === 'ArrowDown') {
    return index + 1
  }
  if (key === 'ArrowUp') {
    return index - 1
  }
  if (key === 'Home') {
    return 0
  }
  return key === 'End' ? count - 1 : null
}

export const NativeChatMessageRail = memo(function NativeChatMessageRail({
  rail,
  railRef,
  scrollRef,
  onSelect,
  onReaderScroll,
  pendingId = null
}: {
  rail: NativeChatMessageRailState
  railRef: React.RefObject<HTMLDivElement | null>
  scrollRef: React.RefObject<HTMLElement | null>
  onSelect: (item: NativeChatRailItem) => void
  onReaderScroll?: (deltaY: number) => void
  /** A tick whose older history is still paging in. */
  pendingId?: string | null
}): React.JSX.Element | null {
  const [target, setTarget] = useState<NativeChatRailPreviewTarget | null>(null)
  const [cardTop, setCardTop] = useState(0)
  const cardRef = useRef<HTMLDivElement | null>(null)
  const closeTimer = useRef<number | null>(null)
  /** A message an arrow key asked to focus, whose tick may not be drawn until the next render. */
  const focusRequest = useRef<string | null>(null)
  const { ticks, items, focusId } = rail

  useLayoutEffect(() => {
    if (focusRequest.current !== focusId) {
      return
    }
    const index = ticks.findIndex((item) => item.id === focusId)
    if (index !== -1) {
      focusRequest.current = null
      railRef.current?.querySelectorAll('button')[index]?.focus()
    }
  }, [focusId, railRef, ticks])

  const previewed = target === null ? null : (ticks.find((item) => item.id === target.id) ?? null)
  const previewedId = rail.previewId !== null && previewed ? previewed.id : null
  const reply = previewedId === null ? (target?.reply ?? '') : rail.previewReply

  // Keep the card inside the pane: start beside the tick, then clamp to the rail host's height.
  useLayoutEffect(() => {
    if (previewedId === null || !target) {
      return
    }
    const card = cardRef.current
    const railNode = railRef.current
    const host = railNode?.offsetParent as HTMLElement | null
    const wanted = target.top - PREVIEW_FIRST_LINE_PX
    if (!card || !railNode || !host) {
      setCardTop(wanted)
      return
    }
    const min = -railNode.offsetTop + 8
    const max = host.clientHeight - railNode.offsetTop - card.offsetHeight - 8
    setCardTop(Math.max(min, Math.min(wanted, max)))
  }, [previewedId, target, reply, railRef])

  if (!rail.visible) {
    return null
  }

  // One tab stop for the whole rail; arrow keys walk it from there.
  const tabId = [focusId, rail.activeId].find((id) => ticks.some((item) => item.id === id)) ?? ticks[0]?.id

  const cancelClose = (): void => {
    if (closeTimer.current !== null) {
      window.clearTimeout(closeTimer.current)
      closeTimer.current = null
    }
  }
  const show = (item: NativeChatRailItem, element: HTMLElement): void => {
    cancelClose()
    setTarget({ id: item.id, top: element.offsetTop + element.offsetHeight / 2, reply: '' })
    rail.onPreview(item.id)
  }
  const close = (): void => {
    cancelClose()
    closeTimer.current = window.setTimeout(() => {
      closeTimer.current = null
      setTarget((current) => current && { ...current, reply: rail.previewReply })
      rail.onPreview(null)
    }, PREVIEW_CLOSE_DELAY_MS)
  }

  return (
    <div
      ref={railRef}
      role="toolbar"
      className="fm-message-rail"
      data-native-chat-rail=""
      data-state={previewedId !== null ? 'open' : undefined}
      aria-label="Your messages"
      aria-orientation="vertical"
      onPointerLeave={close}
      onPointerEnter={cancelClose}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          rail.onFocusItem(null)
          close()
        }
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          close()
          return
        }
        // Through every message, not only the drawn ticks: a long thread samples them.
        const next = railKeyStep(event.key, items.findIndex((item) => item.id === tabId), items.length)
        if (next === null) {
          return
        }
        event.preventDefault()
        const item = items[next]
        if (item) {
          focusRequest.current = item.id
          rail.onFocusItem(item.id)
        }
      }}
      // Forward wheel deltas to the transcript beside it, converting line/page units to pixels.
      onWheel={(event) => {
        const element = scrollRef.current
        if (!element || event.ctrlKey) {
          return
        }
        const scale =
          event.deltaMode === WHEEL_DELTA_LINE
            ? WHEEL_LINE_PX
            : event.deltaMode === WHEEL_DELTA_PAGE
              ? element.clientHeight
              : 1
        onReaderScroll?.(event.deltaY * scale)
        element.scrollTop += event.deltaY * scale
      }}
      // A click in the rail is not a click in the pane's transcript (it would move focus between panes).
      onClick={(event) => event.stopPropagation()}
    >
      {ticks.map((item) => {
        // Preview ownership overrides scroll-position highlighting.
        const lit = item.id === (previewedId ?? rail.activeId)
        return (
          <button
            key={item.id}
            type="button"
            className="fm-message-rail-tick"
            data-tight={ticks.length > NATIVE_CHAT_RAIL_ROOMY_TICKS ? '' : undefined}
            data-lit={lit ? '' : undefined}
            data-rail-tick={item.id}
            tabIndex={item.id === tabId ? 0 : -1}
            aria-label={railItemLabel(item)}
            aria-current={item.id === rail.activeId ? 'true' : undefined}
            aria-busy={item.id === pendingId ? true : undefined}
            onPointerEnter={(event) => {
              if (event.pointerType !== 'touch') {
                show(item, event.currentTarget)
              }
            }}
            onFocus={(event) => {
              rail.onFocusItem(item.id)
              // A click focuses the tick too, and must not reopen the preview it dismissed.
              if (event.currentTarget.matches(':focus-visible')) {
                show(item, event.currentTarget)
              }
            }}
            onClick={(event) => {
              event.stopPropagation()
              onSelect(item)
            }}
          >
            <span aria-hidden className="fm-message-rail-mark" />
          </button>
        )
      })}
      {previewed && previewedId !== null ? (
        <div
          ref={cardRef}
          className="fm-overlay fm-overlay--card fm-message-rail-card"
          role="tooltip"
          style={{ top: cardTop }}
          onPointerEnter={cancelClose}
        >
          <p className="fm-message-rail-card-text">{railItemLabel(previewed)}</p>
          {reply.length > 0 ? <p className="fm-message-rail-card-reply">{reply}</p> : null}
        </div>
      ) : null}
    </div>
  )
})
