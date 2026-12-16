// Ported from stablyai/orca @ ccd4592: src/renderer/src/components/editor/PdfFind.tsx
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes: the bar in the overlay language and our tokens (fm-file-find in ../../../files.css)
// in place of Orca's zinc colours; Phosphor for lucide; a plain input for Orca's IME field (the browser's own IME
// composition is enough for a find query); English words. pdf.js's find events, the counts, Enter / Shift+Enter /
// Escape are Orca's as they are.
import { useCallback, useEffect, useState, type KeyboardEvent, type RefObject } from 'react'
import { CaretDown, CaretUp, X } from '@phosphor-icons/react'
import type { EventBus } from 'pdfjs-dist/web/pdf_viewer.mjs'

type PdfFindProps = {
  isOpen: boolean
  onClose: () => void
  eventBusRef: RefObject<InstanceType<typeof EventBus> | null>
}

/** Orca's getFindRequestQuery: the query as typed, bounded; an all-blank query asks for nothing. */
function findRequestQuery(query: string): string {
  return query.trim() ? query.slice(0, 1000) : ''
}

export default function PdfFind({ isOpen, onClose, eventBusRef }: PdfFindProps): React.JSX.Element | null {
  const [query, setQuery] = useState('')
  const [activeMatch, setActiveMatch] = useState(0)
  const [totalMatches, setTotalMatches] = useState(0)
  const requestQuery = findRequestQuery(query)

  const dispatchFind = useCallback(
    (type: string, findPrevious = false): void => {
      const eventBus = eventBusRef.current
      if (!eventBus || !requestQuery) {
        return
      }
      eventBus.dispatch('find', { source: null, type, query: requestQuery, highlightAll: true, caseSensitive: false, entireWord: false, findPrevious })
    },
    [eventBusRef, requestQuery]
  )
  const findNext = useCallback(() => requestQuery && dispatchFind('again', false), [requestQuery, dispatchFind])
  const findPrevious = useCallback(() => requestQuery && dispatchFind('again', true), [requestQuery, dispatchFind])
  const handleInputRef = useCallback((input: HTMLInputElement | null) => {
    if (!input) {
      return
    }
    input.focus()
    input.select()
  }, [])

  // Subscribe before dispatching: PDF.js can report cached counts synchronously.
  useEffect(() => {
    const eventBus = eventBusRef.current
    if (!eventBus || !isOpen) {
      return
    }
    const handleMatchesCount = (evt: { matchesCount: { current: number; total: number } }): void => {
      setActiveMatch(evt.matchesCount.current)
      setTotalMatches(evt.matchesCount.total)
    }
    eventBus.on('updatefindmatchescount', handleMatchesCount)
    // Navigation and zero-result searches report counts on the control-state event.
    eventBus.on('updatefindcontrolstate', handleMatchesCount)
    return () => {
      eventBus.off('updatefindmatchescount', handleMatchesCount)
      eventBus.off('updatefindcontrolstate', handleMatchesCount)
    }
  }, [eventBusRef, isOpen])

  useEffect(() => {
    if (!isOpen) {
      return
    }
    if (!requestQuery) {
      eventBusRef.current?.dispatch('findbarclose', { source: null })
      return
    }
    dispatchFind('')
  }, [requestQuery, isOpen, dispatchFind, eventBusRef])

  const handleKeyDown = useCallback(
    (e: KeyboardEvent) => {
      e.stopPropagation()
      if (e.key === 'Escape') {
        onClose()
      } else if (e.key === 'Enter' && e.shiftKey) {
        findPrevious()
      } else if (e.key === 'Enter') {
        findNext()
      }
    },
    [onClose, findNext, findPrevious]
  )

  // Reset before the next commit so reopening the same query cannot flash stale counts.
  if ((!isOpen || !requestQuery) && (activeMatch !== 0 || totalMatches !== 0)) {
    setActiveMatch(0)
    setTotalMatches(0)
  }
  if (!isOpen) {
    return null
  }
  return (
    <div className="fm-overlay fm-file-find" role="search" onKeyDown={handleKeyDown}>
      <input
        ref={handleInputRef}
        type="text"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder="Find in page..."
        aria-label="Find in page"
        className="fm-file-find-input"
      />
      {query ? (
        <span className="fm-file-find-count" data-pdf-find-count="">
          {totalMatches > 0 ? `${activeMatch} of ${totalMatches}` : 'No matches'}
        </span>
      ) : null}
      <span className="fm-file-find-rule" aria-hidden />
      <button type="button" className="fm-overlay-control fm-file-tool" onClick={findPrevious} title="Previous match" aria-label="Previous match">
        <CaretUp aria-hidden />
      </button>
      <button type="button" className="fm-overlay-control fm-file-tool" onClick={findNext} title="Next match" aria-label="Next match">
        <CaretDown aria-hidden />
      </button>
      <span className="fm-file-find-rule" aria-hidden />
      <button type="button" className="fm-overlay-control fm-file-tool" onClick={onClose} title="Close" aria-label="Close">
        <X aria-hidden />
      </button>
    </div>
  )
}
