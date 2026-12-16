// Fire (new): while a tab or a chat is carried, every transcript holds still under it (the iPad: "it also
// scrolls up the text of that pane").
//
// Each transcript is marked once when the carry starts (`data-held`: orca-theme.css takes its pointer, its pan, its
// selection and its scroll anchoring), and its reading position is kept: a scroll that still reaches it (a browser's
// own drag or selection scroll near an edge, a pan the platform began before the lift, a reflow under the
// overlay) is put back in the same frame. When the carry ends each transcript still on the page is back exactly
// where it was, and unmarked.

/** The transcripts a carry holds. */
export const HELD_TRANSCRIPT_SELECTOR = '.fm-transcript-viewport'

/** Holds every transcript in `doc` still; returns the release, which puts each back where it was. */
export function holdTranscripts(doc: Document = document): () => void {
  const held = new Map<HTMLElement, { top: number; left: number }>()
  for (const element of doc.querySelectorAll<HTMLElement>(HELD_TRANSCRIPT_SELECTOR)) {
    held.set(element, { top: element.scrollTop, left: element.scrollLeft })
    element.setAttribute('data-held', '')
  }
  const keep = (event: Event): void => {
    const element = event.target as HTMLElement | null
    const at = element ? held.get(element) : undefined
    if (!element || !at) {
      return
    }
    if (element.scrollTop !== at.top) element.scrollTop = at.top
    if (element.scrollLeft !== at.left) element.scrollLeft = at.left
  }
  // Scroll does not bubble: listen in the capture phase, once for the whole carry.
  doc.addEventListener('scroll', keep, true)
  let released = false
  return () => {
    if (released) {
      return
    }
    released = true
    doc.removeEventListener('scroll', keep, true)
    for (const [element, at] of held) {
      element.removeAttribute('data-held')
      if (!element.isConnected) continue
      if (element.scrollTop !== at.top) element.scrollTop = at.top
      if (element.scrollLeft !== at.left) element.scrollLeft = at.left
    }
  }
}
