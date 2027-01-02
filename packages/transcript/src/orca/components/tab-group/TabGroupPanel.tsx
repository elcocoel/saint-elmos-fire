// Ported from stablyai/orca @ ccd4592: src/renderer/src/components/tab-group/TabGroupPanel.tsx
//   (the pane root, its 32px strip and its body) and src/renderer/src/components/tab-bar/tab-bar-surface.tsx
//   (the strip's tab row)
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes:
//   1. The root, strip and body keep Orca's markup, class strings, data attributes, edge-border rules and
//      unfocused-split dim. The body holds the host's chat (children) instead of Orca's editor / terminal /
//      chat surfaces, which Orca paints over it at worktree level.
//   2. Focus moves on a deliberate click anywhere in the pane (Fire: voice and typing follow the
//      focused pane). Orca focuses on pointer-down and on DOM focus; here it is the click, and a click that
//      scrolled (a scrollbar), ended a text selection or landed on a scrollbar does not count. A click in
//      the focused pane does nothing at all, so the composer keeps its focus and selections stay.
//   3. The focused pane in a split is marked `data-connected`; packages/transcript/src/orca/orca-theme.css draws it a faint
//      accent glow from its edges. Orca's `border-b-accent` focus line is left out (the glow replaces it).
//   4. The strip's tab row is tab-bar-surface's strip container without the overflow scroll buttons, the
//      insertion marks or @dnd-kit/sortable reordering; the quick-commands button and pane actions menu are not
//      ported (closing a pane's last tab closes the pane).
//   5. `actions`: the strip's right end holds the host's pane actions, where Orca's pane
//      header keeps its chat settings gear (NativeChatPaneHeader.tsx:125); Fire puts that gear there.
//   6. The strip reveals its active tab and turns a vertical wheel sideways (tab-strip-reveal.ts,
//      Orca's revealTabStripSlot and onWheel); before, a tab past the strip's end stayed out of sight.
//   7. `newTab` is the host's create (+) control, where tab-bar-surface puts its "New tab" menu: right
//      after the tabs, before the strip's actions (Fire: chat-lifecycle's TabBarNewChat).
//   8. `closeAction` names what a tab's close button does (Fire: "Hide", the chat keeps running)
//      and `onTabContextMenu` takes a tab's right-click (Orca's SortableTabContextMenu spot; Fire: its chat menu).
//   9. `dimmed` lets the host say whether an unfocused split dims. A pane showing a file never
//      takes focus (voice never follows a file), so it is not dimmed as an unfocused chat pane is.
//  10. `working` marks a pane whose chat in view is at work (`data-working`), in any pane, focused
//      or not. Its light (`data-working-light`, which lets a running fade finish) draws first in the pane's body,
//      across the pane's own bottom and sides, under the transcript, the composer and the dock (working-light/WorkingLight.tsx).
//  11. A finger's tap in the body of another pane focuses it at once (`focusOnTap`); a click need not follow one.
//  12. `RowEndContext`: what the host draws at the very end of the tab row in the group's top right corner, after the
//      pane's own actions (Fire: the button of a bot's page). A phone shows one pane, and that one has it.
//  13. The tabs' part of the row is a size container (`fm-tab-room`), so a tab's minimum is Orca's 144px or the row's
//      room when that is less, never a share of the strip; the strip says how many tabs it holds (`--fm-tab-count`) for
//      the room it leaves after its last tab when it scrolls, so it can rest on a whole tab at its end (orca-theme.css).
//  14. The strip wears FINGER_HOLD: a finger resting past the last tab selects none of the page (@elmo/ui/finger-hold).
//  15. `PaneInViewContext`: the host says which pane the window's focus is in, whatever that pane shows, and the pane is
//      marked `data-in-view`. A pane with a file or a terminal in front is never `isFocused` (9), yet on a phone, which
//      shows one pane, it is the one to show (side-pane's shell.css reads the mark). Before, a phone read `data-focused`,
//      found no pane with it once a file stood in front, and showed every pane side by side.
//  16. The strip has no `data-single-tab`: it only hid the open tab's line in a pane with one tab (drop-indicator.ts, 4).
import type * as React from 'react'
import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type PointerEvent, type ReactNode } from 'react'
import { FINGER_HOLD } from '@elmo/ui/finger-hold'
import SortableTab, { type PaneTab } from '../tab-bar/SortableTab'
import { WorkingLight } from '../../working-light/WorkingLight'
import { useTabStripReveal } from '../tab-bar/tab-strip-reveal'
import { CONTENT_TAB_CONTAINER_WIDTH_CLASSES } from '../tab-bar/drop-indicator'
import { UNFOCUSED_SPLIT_GROUP_OPACITY } from './split-group-dim'
import type { LeafEdges } from './TabGroupSplitNodeTree'

const TAP_MS = 450 // ui-gate-ok: longer is a press that selects, not a drawn duration
const TAP_PX = 10 // ui-gate-ok: how far a tap may wander, not a drawn size

export const RowEndContext = createContext<ReactNode>(null)
/** Whether this is the pane the window's focus is in, whatever it shows (the host's to say; no pane without it). */
export const PaneInViewContext = createContext(false)

export default function TabGroupPanel({
  groupId,
  tabs,
  activeTabId,
  isFocused,
  hasSplitGroups,
  edges,
  onActivateTab,
  onCloseTab,
  onTabContextMenu,
  closeAction,
  actions,
  newTab,
  dimmed,
  working = false,
  children
}: {
  groupId: string
  tabs: readonly PaneTab[]
  activeTabId: string | null
  isFocused: boolean
  hasSplitGroups: boolean
  edges: LeafEdges
  onActivateTab: (tabId: string) => void
  onCloseTab?: (tabId: string) => void
  /** A tab's right-click, for the host's menu. */
  onTabContextMenu?: (tabId: string, event: MouseEvent<HTMLDivElement>) => void
  /** What a tab's close button does, in its label ("{verb} tab {title}") and hover hint; Orca's "Close" by default. */
  closeAction?: Readonly<{ verb: string; hint?: string }>
  actions?: ReactNode
  /** The host's "+" (Orca's "New tab" menu), drawn right after the last tab. */
  newTab?: ReactNode
  /** Dim this pane as an unfocused split (default: Orca's rule, a split that isn't focused). */
  dimmed?: boolean
  /** The chat in view is at work: its transcript's bottom edge breathes (orca-theme.css). */
  working?: boolean
  children: ReactNode
}): React.JSX.Element {
  const { touchesLeftEdge, touchesRightEdge, touchesTopEdge, touchesBottomEdge } = edges
  const rowEnd = useContext(RowEndContext)
  const inView = useContext(PaneInViewContext)
  const { suppressLeftBorder, suppressRightBorder, suppressBottomBorder } = edges
  const rootRef = useRef<HTMLDivElement>(null)
  const [workingLight, setWorkingLight] = useState(working)
  useLayoutEffect(() => {
    if (working === workingLight) return
    // A very short turn (or another turn during fade-out) lets the current fade finish.
    const light = rootRef.current?.querySelector('.fm-working-light')
    const fade = light?.getAnimations().find((animation) => (animation as CSSTransition).transitionProperty === 'opacity')
    if (!fade) {
      setWorkingLight(working)
      return
    }
    let current = true
    const settle = () => { if (current) setWorkingLight(working) }
    void fade.finished.then(settle, settle)
    return () => { current = false }
  }, [working, workingLight])
  const stripRef = useRef<HTMLDivElement>(null)
  useTabStripReveal(stripRef, activeTabId ?? null, tabs.length)
  // Did anything in the pane scroll since the press? (scroll does not bubble; a capture listener sees it)
  const scrolledSincePress = useRef(false)
  useEffect(() => {
    const root = rootRef.current
    if (!root) return
    const scrolled = (): void => {
      scrolledSincePress.current = true
    }
    root.addEventListener('scroll', scrolled, true)
    return () => root.removeEventListener('scroll', scrolled, true)
  }, [])
  const focusOnClick = (event: MouseEvent<HTMLDivElement>): void => {
    if (isFocused || !activeTabId || event.button !== 0) return
    const target = event.target as HTMLElement
    // a tab's own click picks that tab; its close button stops the click before it gets here
    if (target.closest('[role="tab"]')) return
    if (scrolledSincePress.current) return
    // on a scrollbar: the press landed on a scrollable element, outside its client box
    const scrollable = target.scrollHeight > target.clientHeight || target.scrollWidth > target.clientWidth
    const { offsetX, offsetY } = event.nativeEvent
    if (scrollable && target.clientWidth > 0 && (offsetX > target.clientWidth || offsetY > target.clientHeight)) return
    // the end of a text selection inside this pane is not a click
    const selection = window.getSelection()
    if (selection && !selection.isCollapsed && selection.anchorNode && rootRef.current?.contains(selection.anchorNode)) return
    onActivateTab(activeTabId)
  }
  // A finger's tap on a message only shows its hover buttons, on an iPad: no click follows until the second one. A tap
  // in the body counts by itself then; one on a button or a link is left to its click.
  const pressed = useRef({ x: 0, y: 0, at: 0 })
  const focusOnTap = (event: PointerEvent<HTMLDivElement>): void => {
    const { x, y, at } = pressed.current
    if (event.pointerType !== 'touch' || event.timeStamp - at > TAP_MS || Math.hypot(event.clientX - x, event.clientY - y) > TAP_PX) return
    const target = event.target as HTMLElement
    if (target.closest('[data-tab-group-body-id]') && !target.closest('a, button, input, textarea, summary, [role="button"]')) focusOnClick(event)
  }
  return (
    <div
      ref={rootRef}
      onPointerDown={(event) => {
        scrolledSincePress.current = false
        pressed.current = { x: event.clientX, y: event.clientY, at: event.timeStamp }
      }}
      onPointerUp={focusOnTap}
      onClick={focusOnClick}
      // Dim unfocused splits only when siblings exist; keep vertical seams neutral.
      className={`group/tab-group relative flex flex-col flex-1 min-w-0 min-h-0 overflow-hidden${
        hasSplitGroups
          ? // Why: skip border-l/border-r on edge-touching groups; the split-layout wrapper and sidebar already paint borders at those seams (double line otherwise).
            ` ${touchesLeftEdge || suppressLeftBorder ? '' : 'border-l'} ${
              touchesRightEdge || suppressRightBorder ? '' : 'border-r'
            } ${touchesBottomEdge || suppressBottomBorder ? '' : 'border-b'} border-border`
          : ''
      }`}
      style={(dimmed ?? (hasSplitGroups && !isFocused)) ? { opacity: UNFOCUSED_SPLIT_GROUP_OPACITY } : undefined}
      data-tab-group-id={groupId}
      data-focused={isFocused ? '' : undefined}
      data-in-view={inView ? '' : undefined}
      data-connected={hasSplitGroups && isFocused ? '' : undefined}
      data-working-light={workingLight ? '' : undefined}
      data-working={working ? '' : undefined}
    >
      {/* Each visible split needs its own strip; the shared titlebar cannot represent them all. */}
      <div
        className="@container/tab-strip h-[32px] shrink-0 border-b border-border bg-tab-bar"
        data-tab-group-strip-id={groupId}
        {...FINGER_HOLD}
      >
        <div className="flex h-full items-stretch pr-1.5">
          <div className="fm-tab-room min-w-0 flex-1 h-full">
            <div className="flex items-stretch h-full overflow-hidden flex-1 min-w-0">
              <div
                className="group/tab-strip relative flex min-h-0 w-max min-w-0 max-w-full shrink"
                role="tablist"
              >
                <div ref={stripRef} className="terminal-tab-strip flex h-full min-w-0 max-w-full flex-1 items-stretch overflow-x-auto overflow-y-hidden border-r border-border/70"
                  style={{ '--fm-tab-count': tabs.length } as React.CSSProperties}>
                  {tabs.map((tab, index) => (
                    <div key={tab.id} className={CONTENT_TAB_CONTAINER_WIDTH_CLASSES}>
                      <SortableTab
                        tab={tab}
                        groupId={groupId}
                        isActive={tab.id === activeTabId}
                        hasTabsToRight={index < tabs.length - 1}
                        onActivate={onActivateTab}
                        onClose={onCloseTab}
                        onContextMenu={onTabContextMenu}
                        closeVerb={closeAction?.verb}
                        closeHint={closeAction?.hint}
                      />
                    </div>
                  ))}
                </div>
              </div>
              {newTab}
            </div>
          </div>
          {actions ? <div className="flex shrink-0 items-center pl-1">{actions}</div> : null}
          {rowEnd ? <div className="fm-row-end" data-corner={touchesTopEdge && touchesRightEdge ? '' : undefined}>{rowEnd}</div> : null}
        </div>
      </div>

      <div data-tab-group-body-id={groupId} className="relative flex-1 min-h-0 overflow-hidden">
        {/* The working light: first in the body, so it spans the pane's own bottom and sides, under the pane's content. */}
        <WorkingLight on={workingLight} />
        <div className="absolute inset-0 flex min-h-0 min-w-0 flex-col">{children}</div>
      </div>
    </div>
  )
}
