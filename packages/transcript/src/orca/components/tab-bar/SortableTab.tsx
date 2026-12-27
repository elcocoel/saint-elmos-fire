// Ported from stablyai/orca @ ccd4592: src/renderer/src/components/tab-bar/SortableTab.tsx
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes:
//   1. The tab's root, active indicator, label and close button keep Orca's markup and class strings.
//   2. The leading icon is the chat's agent glyph and its live status dot (Orca: TerminalTabLeadingIcon).
//   3. Dragging uses @dnd-kit/core's useDraggable with Orca's drag data (no @dnd-kit/sortable reordering
//      yet); pin, expand, hover card and unread marks are not ported (rename: change 8).
//   4. Clicking the tab is the one deliberate act that focuses its pane (Fire: voice follows it); the
//      click lets go of keyboard focus so a held Space stays push-to-talk.
//   5. Icons are Fire's Phosphor set instead of lucide-react; labels are English (no i18n).
//   6. Closing hides a chat, it never stops it: the host names what the close button does
//      (`closeVerb`, "Hide" in Fire; Orca's "Close" by default) and may give it a hover hint; a right-click goes
//      to the host's `onContextMenu` (Orca opens SortableTabContextMenu there; Fire, chat-lifecycle's ChatMenu).
//   7. Files: a tab may name its own close verb (a file tab's ✕ is Orca's "Close" beside chat tabs'
//      "Hide"); its title is the file's path on hover (Orca's EditorFileTab tooltip).
//   8. Rename by hand: Orca's rename is ported: a double-click on the title, or the
//      chat menu's "Change title" (chat-lifecycle's requestChatRename, addressed to this tab), opens the title as a field
//      (use-sortable-tab-rename.ts; Orca's compact Input is `.fm-rename-input`); the drag listeners are off while it is
//      open. A chat tab only (a file tab is a file), and another app's chat only when its app offers rename. The title
//      drawn is the one shown at once (the new name until the list has it).
//   10. A chat's tab draws its logo, context ring and lights exactly as the side panel row (ChatTabGlyph,
//      PaneTabMarks); the row's time stays in the panel only.
//   11. Orca's useSortable makes each tab a drop target as well as a source: here useDroppable with the same id and
//      drag data, so a drag over a tab can land beside it; the insertion bar (Orca's getDropIndicatorClasses) is drawn
//      on the edge TabDropIndicatorContext names, as `data-drop-indicator` (orca-theme.css), in Fire's accent.
//   9. The name field edits in place: the
//      label's own box, type and tone, sized to its text by a hidden copy (.fm-tab-rename), with only a caret and a
//      selection (Orca's compact Input drew a box, a stroke and the strip's larger type).
import type * as React from 'react'
import { useCallback, useContext, useMemo, useRef } from 'react'
import { useDraggable, useDroppable } from '@dnd-kit/core'
import { PushPin, X } from '@phosphor-icons/react'
import { FINGER_HOLD } from '@elmo/ui/finger-hold'
import { Tooltip } from '@elmo/ui/Tooltip'
import { chatTitleText } from '@elmo/orca-client/chat-title'
import type { ChatTabFacts } from '@elmo/orca-client/live-chat-controls'
import { useChatRename } from '@elmo/chat-lifecycle/orca/components/tab-bar/use-sortable-tab-rename'
import { isChatTab, isTerminalTab } from '../../store/split-model'
import {
  ACTIVE_TAB_INDICATOR_CLASSES,
  getTabRootStateClasses,
  getTabStripBorderClasses,
  TAB_LABEL_WIDTH_CLASSES
} from './drop-indicator'
import type { TabDragItemData } from '../tab-group/tab-drag-data'
import { TabDropIndicatorContext } from '../tab-group/tab-insertion'

export type PaneTab = {
  id: string
  title: string
  /** Context shown with the title, outside the editable chat name. */
  labelPrefix?: string
  pinnedFile?: boolean
  makePermanent?: () => void
  agent: string
  /** The agent's mark: Orca's provider logo (AgentIcon). */
  glyph: React.ReactNode
  /** The glyph is a finished chat mark (logo and context ring, the side panel row's own); it is not wrapped. */
  glyphIsMark?: boolean
  status?: React.ReactNode
  /** This tab's close verb and hint, over the pane's (a file tab: "Close"). */
  closeVerb?: string
  closeHint?: string
  /** A hover title (a file tab: its path). */
  hint?: string
  /** The chat is at work (the pane's light; the tab shows it with the side panel row's own light). */
  working?: boolean
  hostTab?: ChatTabFacts
  /** Closing it asks first, as Orca asks for a pinned tab (an Orca bot's Home). */
  askBeforeClose?: boolean
}

export default function SortableTab({
  tab,
  groupId,
  isActive,
  hasTabsToRight,
  onActivate,
  onClose,
  onContextMenu,
  closeVerb = 'Close',
  closeHint
}: {
  tab: PaneTab
  groupId: string
  isActive: boolean
  hasTabsToRight: boolean
  onActivate: (tabId: string) => void
  onClose?: (tabId: string) => void
  onContextMenu?: (tabId: string, event: React.MouseEvent<HTMLDivElement>) => void
  closeVerb?: string
  closeHint?: string
}): React.JSX.Element {
  const dragData: TabDragItemData = { kind: 'tab', groupId, unifiedTabId: tab.id, label: tab.title, agent: tab.agent }
  const { attributes, listeners, setNodeRef } = useDraggable({ id: `tab:${groupId}:${tab.id}`, data: dragData })
  const { setNodeRef: setDropRef } = useDroppable({ id: `tab:${groupId}:${tab.id}`, data: dragData })
  const indicator = useContext(TabDropIndicatorContext)
  const dropIndicator = indicator?.groupId === groupId && indicator.visibleTabId === tab.id ? indicator.side : undefined
  const rootRef = useRef<HTMLDivElement | null>(null)
  const setRootRef = useCallback((node: HTMLDivElement | null) => {
    rootRef.current = node
    setNodeRef(node)
    setDropRef(node)
  }, [setNodeRef, setDropRef])
  const {
    canRename,
    shownTitle,
    isEditing,
    renameValue,
    setRenameValue,
    handleRenameOpen,
    commitRename,
    setRenameInputElement,
    onRenameKeyDown
  } = useChatRename({ sessionId: tab.id, title: tab.title, owner: rootRef, enabled: isChatTab(tab.id) || isTerminalTab(tab.id) })
  // Why: while editing, drop drag listeners so typing can't start a drag; attributes stay spread to keep dnd-kit a11y.
  const dragListeners = isEditing ? undefined : listeners
  const label = useMemo(() => tab.hostTab ? chatTitleText(shownTitle) : shownTitle, [tab.hostTab, shownTitle])
  return (
    <div
      ref={setRootRef}
      data-testid="sortable-tab"
      {...FINGER_HOLD}
      data-tab-id={tab.id}
      data-tab-title={label}
      data-tab-pinned={tab.hostTab?.pinned ? '' : undefined}
      // Expose rendered selection so E2E catches visual regressions missed by store-only assertions.
      data-active={isActive ? 'true' : 'false'}
      data-working={tab.working ? '' : undefined}
      data-drop-indicator={dropIndicator}
      {...attributes}
      {...dragListeners}
      role="tab"
      aria-selected={isActive}
      className={`w-full group relative flex items-center h-full px-1.5 text-xs cursor-pointer select-none outline-none focus:outline-none focus-visible:outline-none ${getTabStripBorderClasses(hasTabsToRight, { includeTopBorder: false })} ${getTabRootStateClasses(isActive)}`}
      onClick={(event) => {
        event.currentTarget.blur() // a held Space goes to push-to-talk, never to this tab
        onActivate(tab.id)
      }}
      onDoubleClick={(e) => {
        if (tab.makePermanent) { e.stopPropagation(); tab.makePermanent(); return }
        if (isEditing || !canRename) {
          return
        }
        e.stopPropagation()
        handleRenameOpen()
      }}
      onContextMenu={onContextMenu ? (event) => onContextMenu(tab.id, event) : undefined}
      title={tab.hint}
    >
      {isActive && <span className={ACTIVE_TAB_INDICATOR_CLASSES} aria-hidden />}
      {tab.pinnedFile && <PushPin className="mr-1 shrink-0" aria-label="Pinned"/>}
      {tab.glyphIsMark ? tab.glyph : <span className="fm-glyph mr-1.5 shrink-0" aria-hidden>{tab.glyph}</span>}
      {isEditing ? (
        // The name edits in place: the label's box, type and tone, sized to its text by the hidden copy after it.
        <span className="fm-tab-rename mr-1" data-value={renameValue}>
        <input
          ref={setRenameInputElement}
          type="text"
          size={1}
          className="fm-tab-rename-input"
          data-tab-rename-input="true"
          value={renameValue}
          aria-label={`Rename tab ${label}`}
          onChange={(event) => setRenameValue(event.target.value)}
          onBlur={commitRename}
          onKeyDown={onRenameKeyDown}
          // Why: stop bubbling so clicking inside the input doesn't activate the tab or start a dnd-kit drag.
          onPointerDown={(event) => event.stopPropagation()}
          onMouseDown={(event) => event.stopPropagation()}
          onClick={(event) => event.stopPropagation()}
          onDoubleClick={(event) => event.stopPropagation()}
          onContextMenu={(event) => event.stopPropagation()}
          spellCheck={false}
        />
        </span>
      ) : (
        <span className={`${TAB_LABEL_WIDTH_CLASSES} mr-1${tab.makePermanent ? ' fm-file-tab-preview' : ''}`}>{tab.labelPrefix}{label}</span>
      )}
      {!isEditing && tab.hostTab?.color ? <span aria-hidden="true" className="fm-chat-tab-color"
        style={{ '--fm-tab-color': tab.hostTab.color } as React.CSSProperties} /> : null}
      {tab.hostTab?.pinned ? <PushPin className="mr-1 min-w-0 w-3 h-3 text-muted-foreground" aria-label="Pinned tab" /> : null}
      {tab.status ? <span className="mr-1.5 shrink-0 inline-flex">{tab.status}</span> : null}
      {onClose && !tab.pinnedFile && <Tooltip label={tab.closeVerb ? tab.closeHint : closeHint} side="bottom">
        <button
                className={`relative z-10 flex items-center justify-center w-4 h-4 rounded-sm shrink-0 ${
                  isActive
                    ? 'text-muted-foreground hover:text-foreground hover:bg-muted focus-visible:text-foreground focus-visible:bg-muted'
                    : 'text-transparent group-hover:text-muted-foreground hover:!text-foreground hover:!bg-muted focus-visible:!text-foreground focus-visible:!bg-muted'
                }`}
                // Why: stable accessible name lets E2E drive the real close path instead of calling the store.
                aria-label={`${tab.closeVerb ?? closeVerb} tab ${label}`}
                type="button"
                data-tab-close-button="true"
                onPointerDown={(e) => {
                  if (e.button === 0) {
                    e.stopPropagation()
                  }
                }}
                onMouseDown={(e) => {
                  if (e.button === 0) {
                    e.stopPropagation()
                  }
                }}
                onClick={(e) => {
                  e.preventDefault()
                  e.stopPropagation()
                  onClose(tab.id)
                }}
              >
                <X className="w-3 h-3" />
        </button>
      </Tooltip>}
    </div>
  )
}
