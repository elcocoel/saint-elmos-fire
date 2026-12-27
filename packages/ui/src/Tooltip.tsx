// Fire's one tooltip, in Linear's manner: a small floating surface in Fire's own tokens (.fm-tooltip in
// overlay.css: the pop-overs' surface, ink, hairline and shadow, so every theme in light and dark), 240 px at most and two
// lines, then an ellipsis. It shows after a short hover intent or at once on keyboard focus, grows out of the side that
// faces its trigger (small scale + fade), and a neighbour reached while one is warm appears with no wait and no motion
// (tooltip-timing.ts). It never takes the pointer, never covers its trigger, closes on Escape, press, scroll, when the
// pointer is no longer over the trigger and when the trigger leaves the screen under a pointer that rests.
//
//   <Tooltip label="Search" side="right"><button aria-label="Search">…</button></Tooltip>
//
// Where: icon-only controls (their name), and text that is actually cut off on screen (then its full name). Text that is
// fully visible gets none. The control keeps its own accessible name; the bubble is only the sighted way to the same word.
//
// `installTitleTooltips()` applies the same rule to markup that still carries a native `title` (the lifted widgets): an
// icon-only control shows its title cut to a name (before a "(", ": ", ". " or " — "); an element with visible text
// shows nothing unless that text is truncated, then the text itself. The system's slow, unstyled tooltip never shows.
import { cloneElement, isValidElement, type ReactElement, type SyntheticEvent } from 'react'
import { hovers } from './finger-hover'
import { createTooltipTiming } from './tooltip-timing'

export type TooltipSide = 'top' | 'bottom' | 'left' | 'right'

const timing = createTooltipTiming()
const GAP = 8 // from the trigger to the surface
const EDGE = 4 // never closer than this to the window's edge

interface Open {
  target: Element
  label: string
  side: TooltipSide
}
let current: Open | null = null
let bubble: HTMLDivElement | null = null
let textNode: HTMLSpanElement | null = null
let listening = false
let watching: IntersectionObserver | null = null

const OPPOSITE: Record<TooltipSide, TooltipSide> = { top: 'bottom', bottom: 'top', left: 'right', right: 'left' }

function ensureBubble(target: Element): HTMLDivElement {
  const doc = target.ownerDocument
  if (!bubble || bubble.ownerDocument !== doc) {
    bubble = doc.createElement('div')
    bubble.className = 'fm-tooltip'
    bubble.setAttribute('role', 'tooltip')
    bubble.setAttribute('aria-hidden', 'true') // the control's own name is what a screen reader reads
    textNode = doc.createElement('span')
    textNode.className = 'fm-tooltip-text'
    bubble.append(textNode)
  }
  const host = target.closest('dialog[open]') ?? doc.body
  if (bubble.parentElement !== host) host.append(bubble)
  return bubble
}

function room(rect: DOMRect, size: { width: number; height: number }, side: TooltipSide, win: Window): boolean {
  switch (side) {
    case 'top': return rect.top - GAP - size.height >= EDGE
    case 'bottom': return rect.bottom + GAP + size.height <= win.innerHeight - EDGE
    case 'left': return rect.left - GAP - size.width >= EDGE
    case 'right': return rect.right + GAP + size.width <= win.innerWidth - EDGE
  }
}

/** Place the bubble outside `target` on `side` (or the opposite one if that has no room), centred, kept inside the window. */
export function placeTooltip(target: Element, side: TooltipSide): void {
  if (!bubble) return
  const win = target.ownerDocument.defaultView ?? window
  const rect = target.getBoundingClientRect()
  const size = { width: bubble.offsetWidth, height: bubble.offsetHeight }
  const use = room(rect, size, side, win) || !room(rect, size, OPPOSITE[side], win) ? side : OPPOSITE[side]
  let left: number
  let top: number
  if (use === 'top' || use === 'bottom') {
    left = rect.left + rect.width / 2 - size.width / 2
    left = Math.max(EDGE, Math.min(left, win.innerWidth - EDGE - size.width))
    top = use === 'top' ? rect.top - GAP - size.height : rect.bottom + GAP
  } else {
    top = rect.top + rect.height / 2 - size.height / 2
    top = Math.max(EDGE, Math.min(top, win.innerHeight - EDGE - size.height))
    left = use === 'left' ? rect.left - GAP - size.width : rect.right + GAP
  }
  bubble.style.left = `${Math.round(left)}px`
  bubble.style.top = `${Math.round(top)}px`
  bubble.dataset.side = use
  // it grows out of the edge that faces the trigger, at the trigger's own centre line
  const cx = Math.round(Math.max(0, Math.min(size.width, rect.left + rect.width / 2 - left)))
  const cy = Math.round(Math.max(0, Math.min(size.height, rect.top + rect.height / 2 - top)))
  bubble.style.transformOrigin =
    use === 'top' ? `${cx}px 100%` : use === 'bottom' ? `${cx}px 0` : use === 'left' ? `100% ${cy}px` : `0 ${cy}px`
}

/** The trigger leaves without the pointer moving (its chat changed, its list went away): the name goes with it. */
function watchTrigger(open: Open) {
  watching?.disconnect()
  const Observer = open.target.ownerDocument.defaultView?.IntersectionObserver
  watching = Observer ? new Observer((seen) => { if (current === open && !seen.at(-1)!.isIntersecting) hideNow() }) : null
  watching?.observe(open.target)
}

function show(open: Open, instant: boolean) {
  if (!open.target.isConnected) return hideNow() // gone during the hover intent
  const el = ensureBubble(open.target)
  current = open
  textNode!.textContent = open.label
  if (instant) el.dataset.instant = 'true'
  else delete el.dataset.instant
  placeTooltip(open.target, open.side)
  watchTrigger(open)
  // a frame later, so the closed state is painted first and the open one has something to grow from
  if (instant) el.dataset.open = 'true'
  else open.target.ownerDocument.defaultView?.requestAnimationFrame(() => { if (current === open) el.dataset.open = 'true' })
  if (!listening) {
    listening = true
    const doc = open.target.ownerDocument
    const win = doc.defaultView ?? window
    doc.addEventListener('keydown', onKey, true)
    doc.addEventListener('scroll', hideNow, true)
    doc.addEventListener('pointermove', onMove, { capture: true, passive: true })
    win.addEventListener('resize', hideNow)
    win.addEventListener('blur', hideNow)
  }
}

function hide() {
  if (bubble) delete bubble.dataset.open
  restoreTitle()
  watching?.disconnect()
  watching = null
  current = null
}

/** Close now, and forget a pending open. */
export function hideNow(): void {
  timing.leave(hide)
  if (!timing.isOpen) restoreTitle()
}

function onKey(event: KeyboardEvent) {
  if (event.key === 'Escape' && timing.isOpen) hideNow() // Escape closes the bubble and nothing else
}

/** While one is open: the pointer is no longer over its trigger (or the trigger is gone), so it goes. */
function onMove(event: PointerEvent) {
  if (!current) return
  const over = event.target instanceof Node ? event.target : null
  if (!current.target.isConnected || (over && !current.target.contains(over) && !focusedOn(current.target))) hideNow()
}
const focusedOn = (target: Element) => target.matches(':focus-visible')

/** Open `label` on `target` after the hover intent (or at once while one is warm). */
export function hoverTooltip(target: Element, label: string, side: TooltipSide = 'top'): void {
  if (!label) return
  if (current?.target === target) return
  if (current) hide()
  timing.hover((instant) => show({ target, label, side }, instant))
}

/** Open `label` on `target` now (keyboard focus). */
export function focusTooltip(target: Element, label: string, side: TooltipSide = 'top'): void {
  if (!label) return
  if (current?.target === target) return
  if (current) hide()
  timing.focus((instant) => show({ target, label, side }, instant))
}

export function Tooltip({ label, side = 'top', children }: { label: string | null | undefined; side?: TooltipSide; children: ReactElement }) {
  if (!label || !isValidElement(children)) return children
  const props = children.props as Record<string, ((event: SyntheticEvent) => void) | undefined>
  const chain = (name: string, run: (event: SyntheticEvent) => void) => (event: SyntheticEvent) => {
    props[name]?.(event)
    run(event)
  }
  return cloneElement(children as ReactElement<Record<string, unknown>>, {
    onPointerEnter: chain('onPointerEnter', (e) => {
      if (hovers(e as unknown as PointerEvent)) hoverTooltip(e.currentTarget as Element, label, side) // a finger has no hover
    }),
    onPointerLeave: chain('onPointerLeave', () => hideNow()),
    onPointerDown: chain('onPointerDown', () => hideNow()), // pressed: the bubble has done its job
    onFocus: chain('onFocus', (e) => {
      const el = e.currentTarget as Element
      if (el.matches(':focus-visible')) focusTooltip(el, label, side) // not after a click's focus
    }),
    onBlur: chain('onBlur', () => hideNow()),
  })
}

// ---- what shows, and for which markup ---------------------------------------------------------------------------------

/** A title is a name: cut at the first aside, hint or second sentence. "Mute the spoken reply (when voice is on)" → "Mute the spoken reply". */
export function tooltipName(text: string): string {
  const first = text.replace(/\s+/g, ' ').trim()
  const cut = first.search(/ \(|: |\. | — | – /)
  return (cut > 0 ? first.slice(0, cut) : first).trim()
}

/** The first node in or under `el` whose text is cut off on screen by an ellipsis. */
export function truncatedNode(el: Element, limit = 40): Element | null {
  const win = el.ownerDocument.defaultView
  if (!win) return null
  const nodes: Element[] = [el, ...Array.from(el.querySelectorAll('*')).slice(0, limit)]
  for (const node of nodes) {
    if (!node.textContent?.trim()) continue
    const style = win.getComputedStyle(node)
    const clamped = style.webkitLineClamp !== 'none' && node.scrollHeight > node.clientHeight + 1
    const ellipsed = style.textOverflow === 'ellipsis' && node.scrollWidth > node.clientWidth + 1
    if (clamped || ellipsed) return node
  }
  return null
}

const visibleText = (el: Element) => (el.textContent ?? '').replace(/\s+/g, '').length > 0

/** What the bubble says for `el`, or null: an icon-only control's name, or the full text of what is truncated. */
export function tooltipLabelFor(el: Element, title: string | null): string | null {
  if (!visibleText(el)) return title ? tooltipName(title) || null : null
  const cut = truncatedNode(el)
  return cut ? (cut.textContent ?? '').replace(/\s+/g, ' ').trim() || null : null
}

const held = new WeakMap<Element, string>()
let titled: Element | null = null

function takeTitle(el: Element): string | null {
  const title = el.getAttribute('title')
  if (title) {
    held.set(el, title)
    el.removeAttribute('title') // the system's tooltip never shows
  }
  return held.get(el) ?? null
}

function restoreTitle() {
  if (titled && held.has(titled) && !titled.hasAttribute('title')) titled.setAttribute('title', held.get(titled)!)
  titled = null
}

/** Route every native `title` (and any truncated text) through the bubble. Returns the remover. */
export function installTitleTooltips(doc: Document = document): () => void {
  const reach = (event: Event): { el: Element; title: string | null } | null => {
    const from = event.target instanceof Element ? event.target : null
    if (!from || from.closest('.fm-tooltip')) return null
    const withTitle = from.closest('[title]:not([title=""]), [data-tip-held]')
    if (withTitle) return { el: withTitle, title: takeTitle(withTitle) }
    // no title: text cut off on screen still says its name, on the nearest box that is cut
    let node: Element | null = from
    for (let depth = 0; node && depth < 3; depth++, node = node.parentElement) {
      if (visibleText(node) && truncatedNode(node, 0)) return { el: node, title: null }
    }
    return null
  }
  const open = (event: Event, now: boolean) => {
    const hit = reach(event)
    if (!hit) return
    if (titled && titled !== hit.el) { hideNow(); restoreTitle() }
    if (hit.el.hasAttribute('data-tip-held') || held.has(hit.el)) titled = hit.el
    hit.el.setAttribute('data-tip-held', '')
    const label = tooltipLabelFor(hit.el, hit.title)
    if (!label) return
    if (now) focusTooltip(hit.el, label, 'top')
    else hoverTooltip(hit.el, label, 'top')
  }
  const over = (event: Event) => { if (hovers(event as PointerEvent)) open(event, false) } // a finger has no hover
  const out = (event: Event) => {
    const related = (event as PointerEvent).relatedTarget
    const el = event.target instanceof Element ? event.target.closest('[data-tip-held]') : null
    if (el && !(related instanceof Node && el.contains(related))) { hideNow(); restoreTitle() }
  }
  const focusIn = (event: Event) => {
    if (event.target instanceof Element && event.target.matches(':focus-visible')) open(event, true)
  }
  const press = () => hideNow()
  doc.addEventListener('pointerover', over, true)
  doc.addEventListener('pointerout', out, true)
  doc.addEventListener('focusin', focusIn, true)
  doc.addEventListener('focusout', press, true)
  doc.addEventListener('pointerdown', press, true)
  return () => {
    doc.removeEventListener('pointerover', over, true)
    doc.removeEventListener('pointerout', out, true)
    doc.removeEventListener('focusin', focusIn, true)
    doc.removeEventListener('focusout', press, true)
    doc.removeEventListener('pointerdown', press, true)
  }
}
