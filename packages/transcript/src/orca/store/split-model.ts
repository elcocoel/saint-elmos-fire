// Ported from stablyai/orca @ ccd4592: the split behaviour of src/renderer/src/store/slices/tabs/
//   (tab groups, split by drop zone, close and collapse, focus the sibling) and tab-drag-drop-commit.ts
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes:
//   1. Pure functions over one Fire layout (Orca keeps one per worktree in its zustand slices and the
//      main-process layout owner). Tab ids are Orca chat sessionIds; a chat sits in at most one pane.
//   2. The layout operations are Orca's own (shared/workspace-layout/tab-group-layout-tree.ts):
//      buildSplitNode, replaceLeaf, updateSplitRatio (a drop's and a close's are Orca's whole action now: 8).
//   3. "focused" is Orca's activeGroupId; in Fire the focused pane's active tab is the chat voice and
//      typing go to, and it only changes through these explicit actions.
//   4. A tab is a chat (its sessionId) or a file
//      (`file:<sessionId>:<path>`, the chat whose words name it, by whose read rule the engine reads it). A file opens
//      beside the chat, Orca's way (editor-open-target-group.ts, adjacent-link-open-group.ts): a view of it already open
//      is shown where it is, else the neighbouring pane, else the chat's pane splits right; focus never moves. Voice
//      never follows a file: a file tab never takes focus (a click on it shows it, a drag of it keeps focus where it
//      was), and the chat voice talks to is the focused pane's newest chat tab. An older build's prune drops file tabs,
//      which is the rollback.
//   5. A drop on a pane's tab strip goes beside the tab its bar showed (Orca's commitTabDragDrop: a reorder in the same
//      pane, a move into another), from the panes or from the side panel's rows alike.
//   6. Terminal tabs: a tab can be a terminal (`terminal:<home>:<handle>`, its app's terminal handle), opened
//      as a tab in the focused pane as Orca's tab.newTerminal opens one in the active group. Like a file it never takes
//      focus or the voice (a click shows it where it is, a drag keeps focus where it was); unlike a file it is no chat's,
//      so the prune keeps it (its pane closes it when its app says it stopped). An older build's prune drops it.
//   7. Terminal agents: a tab can be an agent Orca runs in a terminal (`agent:<home>:<handle>`), one
//      session with two views (its terminal, its transcript), as Orca's terminal tab with its viewMode. It is a chat in
//      every way here: listed, kept by the prune while its app lists it, taking focus, voice and typing (the composer and
//      the voice type into its PTY: engine terminal_agents.py).
//   8. Orca's own tab actions: a drag's end and a close are no longer ported here. They run Orca 1.4.309's
//      shipped code, carried byte for byte in packages/orca-sidebar/lift (tabs-drop-actions.ts, tabs-move-actions.ts,
//      tab-selection-history.ts, tab-drop-displayed-order.ts) through its adapter (packages/orca-sidebar/src/tabs.ts:
//      commitDrop, Orca's commitTabDragDrop; closeTab, the state change of Orca's closeUnifiedTab, which cannot run outside
//      Orca's window). So a drop on an edge makes a new group even for a group's only tab, a reorder changes no active tab,
//      a closed tab's successor is the last used one, else its right-hand neighbour, and a workspace's only group stays
//      when its last tab closes (the floor draws it as Fire's empty floor: emptyFloor). What stays Fire's is marked
//      "Fire on top" where it runs: a file or terminal never takes focus, a pinned file stays pinned where it lands, a file
//      opened with nothing open fills the empty group, and a chat dragged in from the side panel's rows (no Orca tab yet).
//   9. A phone shows one pane, the focused one (side-pane's shell.css), so it has no beside: a file opens in that pane
//      (openFileInView), and a view of it in a pane out of sight comes over. Before, a file link's file opened in a pane
//      a phone never shows, and the tap showed nothing. Focus stays, as with every file.
//  10. Browser tabs: a tab can be a chat's browser page (`browser:<sessionId>`, one a chat). It opens beside its chat as
//      a file does, goes when the chat goes, and never takes focus or the voice.
import type { TabGroup, TabGroupLayoutNode } from '../shared/tab-types'
import {
  buildSplitNode,
  replaceLeaf,
  updateSplitRatio
} from '../shared/workspace-layout/tab-group-layout-tree'
import { pickAdjacentLinkOpenGroupId, resolveLinkOpenSidePlacement } from '../shared/workspace-layout/adjacent-link-open-group'
import type { TabDragItemData, TabDropZone, TabInsertion } from '../components/tab-group/tab-drag-data'
import { closeTab as orcaCloseTab, commitDrop, type WorkspaceTabs } from '@elmo/orca-sidebar/generated/tabs'
import { keepEmptied, openBotChat, openPlainChat, type BotLookup, type BotPaneGroup } from './bot-space'

const FILE_TAB = 'file:'

/** A file tab's id: the chat that names the file, and the file's path. '' for no chat: a file on this machine by its
 *  whole path, opened from an app's page. */
export function fileTabId(sessionId: string, path: string): string {
  return `${FILE_TAB}${sessionId}:${path}`
}

/** A file tab's chat ('' for none) and path (chat ids hold no colon), or null for a chat tab. */
export function parseFileTab(tabId: string): { sessionId: string; path: string } | null {
  if (!tabId.startsWith(FILE_TAB)) return null
  const rest = tabId.slice(FILE_TAB.length)
  const colon = rest.indexOf(':')
  return colon >= 0 && colon < rest.length - 1 ? { sessionId: rest.slice(0, colon), path: rest.slice(colon + 1) } : null
}

export function isFileTab(tabId: string | null | undefined): boolean {
  return typeof tabId === 'string' && tabId.startsWith(FILE_TAB)
}

const TERMINAL_TAB = 'terminal:'

/** A terminal tab's id: its app (home) and the app's handle for the terminal. */
export function terminalTabId(home: string, handle: string): string {
  return `${TERMINAL_TAB}${home}:${handle}`
}

/** A terminal tab's app and handle (home ids hold no colon), or null for any other tab. */
export function parseTerminalTab(tabId: string): { home: string; handle: string } | null {
  if (!tabId.startsWith(TERMINAL_TAB)) return null
  const rest = tabId.slice(TERMINAL_TAB.length)
  const colon = rest.indexOf(':')
  return colon > 0 && colon < rest.length - 1 ? { home: rest.slice(0, colon), handle: rest.slice(colon + 1) } : null
}

export function isTerminalTab(tabId: string | null | undefined): boolean {
  return typeof tabId === 'string' && tabId.startsWith(TERMINAL_TAB)
}

const BROWSER_TAB = 'browser:'

/** The tab of a chat's browser page. */
export function browserTabId(sessionId: string): string {
  return `${BROWSER_TAB}${sessionId}`
}

/** The chat whose browser page a tab shows, or null for any other tab. */
export function chatOfBrowserTab(tabId: string | null | undefined): string | null {
  return typeof tabId === 'string' && tabId.startsWith(BROWSER_TAB) ? tabId.slice(BROWSER_TAB.length) : null
}

export function isBrowserTab(tabId: string | null | undefined): boolean {
  return chatOfBrowserTab(tabId) !== null
}

const AGENT_TAB = 'agent:'

/** A terminal agent's tab id: its app (home) and the app's handle for the agent's terminal. */
export function agentTabId(home: string, handle: string): string {
  return `${AGENT_TAB}${home}:${handle}`
}

/** A terminal agent tab's app and handle, or null for any other tab. */
export function parseAgentTab(tabId: string): { home: string; handle: string } | null {
  if (!tabId.startsWith(AGENT_TAB)) return null
  const rest = tabId.slice(AGENT_TAB.length)
  const colon = rest.indexOf(':')
  return colon > 0 && colon < rest.length - 1 ? { home: rest.slice(0, colon), handle: rest.slice(colon + 1) } : null
}

export function isAgentTab(tabId: string | null | undefined): tabId is string {
  return typeof tabId === 'string' && tabId.startsWith(AGENT_TAB)
}

/** A tab that is a chat (its sessionId, or a terminal agent's), not a file, a terminal or a browser page: the only kind voice and
 *  typing follow. */
export function isChatTab(tabId: string | null | undefined): tabId is string {
  return typeof tabId === 'string' && !isFileTab(tabId) && !isTerminalTab(tabId) && !isBrowserTab(tabId)
}

export type SplitState = Readonly<{
  groups: Readonly<Record<string, TabGroup>>
  layout: TabGroupLayoutNode | null
  focusedGroupId: string | null
  /** Each Orca bot's last tabs, for when its pane opens again (bot-space.ts). */
  botMemory?: Readonly<Record<string, { tabOrder: string[]; activeTabId: string | null; recentTabIds?: string[] }>>
}>

export const EMPTY_SPLIT: SplitState = { groups: {}, layout: null, focusedGroupId: null }

let counter = 0
export function newGroupId(): string {
  counter += 1
  return `g${Date.now().toString(36)}${counter.toString(36)}`
}

export function groupOfTab(state: SplitState, tabId: string): string | null {
  for (const group of Object.values(state.groups)) if (group.tabOrder.includes(tabId)) return group.id
  return null
}

/** The chat voice talks to: the focused pane's active tab, or with a file or a terminal in front of it, that pane's
 *  newest chat tab (voice never follows a file or a terminal; null leaves the voice where it was). */
export function connectedTab(state: SplitState): string | null {
  const group = state.focusedGroupId ? state.groups[state.focusedGroupId] : undefined
  if (!group) return null
  if (isChatTab(group.activeTabId)) return group.activeTabId
  const recent = [...(group.recentTabIds ?? [])].reverse()
  return recent.find((id) => isChatTab(id) && group.tabOrder.includes(id)) ?? null
}

function withActive(group: TabGroup, tabId: string): TabGroup {
  const recent = (group.recentTabIds ?? []).filter((id) => id !== tabId)
  return { ...group, activeTabId: tabId, recentTabIds: [...recent, tabId] }
}

/** The panes as Orca's slice holds one workspace's tabs (packages/orca-sidebar/src/tabs.ts), and back: Fire's focused pane
 *  is Orca's active group; Fire's own fields on a group (pinned and preview files, a bot's pane) ride along. */
function toOrca(state: SplitState): WorkspaceTabs {
  return { groups: Object.values(state.groups), layout: state.layout, activeGroupId: state.focusedGroupId }
}
function fromOrca(state: SplitState, ws: WorkspaceTabs): SplitState {
  return { ...state, groups: Object.fromEntries(ws.groups.map((group) => [group.id, group as TabGroup])),
    layout: ws.layout, focusedGroupId: ws.activeGroupId }
}

/** Fire on top: a file's pin and preview marks are the pane's (Orca has neither on a group); a tab leaving a pane takes
 *  them out of it. */
function withoutMarks(state: SplitState, groupId: string, tabId: string): SplitState {
  const group = state.groups[groupId]
  if (!group || (!group.pinnedFileIds?.includes(tabId) && group.previewFileId !== tabId)) return state
  return { ...state, groups: { ...state.groups, [groupId]: { ...group,
    ...(group.pinnedFileIds?.includes(tabId) ? { pinnedFileIds: group.pinnedFileIds.filter(id => id !== tabId) } : {}),
    ...(group.previewFileId === tabId ? { previewFileId: undefined } : {}) } } }
}

/** Close a tab: Orca's closeUnifiedTab (packages/orca-sidebar/src/tabs.ts closeTab, tabs-close-actions.ts:76-189): its
 *  pane's next active tab is the last used one, else the right-hand neighbour; an emptied pane leaves the layout while
 *  another remains, and focus moves to its successor; a workspace's only pane stays, empty. */
function removeTab(state: SplitState, tabId: string): SplitState {
  const groupId = groupOfTab(state, tabId)
  const ws = groupId ? orcaCloseTab(toOrca(state), tabId) : null
  return ws && groupId ? withoutMarks(fromOrca(state, ws), groupId, tabId) : state
}

/** A workspace's only pane with no tab left (Orca keeps it on close): the floor draws Fire's empty floor for it. */
export function emptyFloor(state: SplitState): boolean {
  return state.layout?.type === 'leaf' && !state.groups[state.layout.groupId]?.tabOrder.length
}

/** A tab out of its pane, for the bot space's moves (bot-space.ts). */
export const removeTabOf = removeTab

export type FileTabPathResolver = (file: NonNullable<ReturnType<typeof parseFileTab>>) => string | null

/** Retarget open files in place, including tabs whose parent folder moved. */
export function remapFileTabs(state: SplitState, resolve: FileTabPathResolver): SplitState {
  const replacements = new Map<string, string>()
  for (const { tabOrder } of Object.values(state.groups)) {
    for (const tab of tabOrder) {
      const file = parseFileTab(tab)
      const path = file && resolve(file)
      if (file && path && path !== file.path) replacements.set(tab, fileTabId(file.sessionId, path))
    }
  }
  if (!replacements.size) return state

  // If a missing destination was already open, the tab showing the moved file
  // keeps its place. Closing the duplicate also updates its previous pane.
  let next = state
  for (const target of replacements.values()) {
    if (!replacements.has(target)) next = removeTab(next, target)
  }
  const groups = { ...next.groups }
  const map = (id: string) => replacements.get(id) ?? id
  for (const [id, group] of Object.entries(groups)) {
    if (!group.tabOrder.some((tab) => replacements.has(tab))) continue
    groups[id] = {
      ...group,
      tabOrder: group.tabOrder.map(map),
      activeTabId: group.activeTabId && map(group.activeTabId),
      recentTabIds: group.recentTabIds?.map(map),
      pinnedFileIds: group.pinnedFileIds?.map(map),
      previewFileId: group.previewFileId && map(group.previewFileId)
    }
  }
  return { ...next, groups }
}

/** A sidebar click: show the chat where it already is, else in the focused pane (Orca opens in the active group). */
export function openChat(state: SplitState, tabId: string, bots?: BotLookup): SplitState {
  // An Orca bot's chats open in the bot's own pane (bot-space.ts, the one place that rule lives).
  const bot = bots?.(tabId)
  if (bot) return openBotChat(state, tabId, bot, removeTab, newGroupId)
  const plain = bots && isChatTab(tabId) ? openPlainChat(state, tabId) : null
  if (plain) return plain
  const existing = groupOfTab(state, tabId)
  if (existing) {
    if (state.focusedGroupId === existing && state.groups[existing].activeTabId === tabId) return state
    return { ...state, focusedGroupId: existing, groups: { ...state.groups, [existing]: withActive(state.groups[existing], tabId) } }
  }
  const focused = state.focusedGroupId ? state.groups[state.focusedGroupId] : undefined
  if (!focused || !state.layout) {
    const id = newGroupId()
    return { groups: { [id]: { id, activeTabId: tabId, tabOrder: [tabId], recentTabIds: [tabId] } }, layout: { type: 'leaf', groupId: id }, focusedGroupId: id }
  }
  const group = withActive({ ...focused, tabOrder: [...focused.tabOrder, tabId] }, tabId)
  return { ...state, groups: { ...state.groups, [group.id]: group } }
}

/**
 * A new chat from a pane's "+" (Orca's launchAgentInNewTab with that groupId): the tab joins that pane, becomes its
 * active tab, and the pane takes focus. A pane that has gone meanwhile falls back to the sidebar's rule (openChat).
 */
export function openChatIn(state: SplitState, groupId: string, tabId: string, bots?: BotLookup): SplitState {
  const group = state.groups[groupId]
  const bot = bots?.(tabId)
  if (bot && (group as BotPaneGroup | undefined)?.bot !== bot.bot) return openChat(state, tabId, bots)
  if (!group || groupOfTab(state, tabId)) return openChat(state, tabId, bots)
  const next = withActive({ ...group, tabOrder: [...group.tabOrder, tabId] }, tabId)
  return { ...state, focusedGroupId: groupId, groups: { ...state.groups, [groupId]: next } }
}

/** A click on a pane's tab: the deliberate act that moves focus (and so the voice) there. A file or terminal tab is shown
 *  where it is and focus stays (voice never follows a file or a terminal). */
export function activateTab(state: SplitState, groupId: string, tabId: string): SplitState {
  const group = state.groups[groupId]
  if (!group || !group.tabOrder.includes(tabId)) return state
  if (!isChatTab(tabId)) {
    if (group.activeTabId === tabId) return state
    return { ...state, groups: { ...state.groups, [groupId]: withActive(group, tabId) } }
  }
  if (state.focusedGroupId === groupId && group.activeTabId === tabId) return state
  return { ...state, focusedGroupId: groupId, groups: { ...state.groups, [groupId]: withActive(group, tabId) } }
}

/** Open a file in this pane (a link inside a file already open there: Orca opens it where the reader looks); a view of
 *  it already open anywhere is shown where it is. Focus stays. */
export function openFileInPane(state: SplitState, tabId: string, groupId: string): SplitState {
  const existing = groupOfTab(state, tabId)
  const target = existing ?? (state.groups[groupId] ? groupId : null)
  if (!target) return openFileBeside(state, tabId)
  const group = state.groups[target]!
  if (group.activeTabId === tabId) return state
  const next = withActive(existing ? group : { ...group, tabOrder: [...group.tabOrder, tabId] }, tabId)
  return { ...state, groups: { ...state.groups, [target]: next } }
}

/** Where a file opens when one pane is all there is to see (a phone): in the focused pane, in front. A view of it in
 *  another pane, which is out of sight there, comes over; with no pane in focus it opens as ever. Focus stays. */
export function openFileInView(state: SplitState, tabId: string): SplitState {
  const view = state.focusedGroupId
  if (!view || !state.groups[view]) return openFileBeside(state, tabId)
  const from = groupOfTab(state, tabId)
  const base = from && from !== view ? { ...closeTab(state, tabId), focusedGroupId: view } : state
  return openFileInPane(base, tabId, view)
}

/**
 * A terminal as a tab (Orca's tab.newTerminal: a new tab in the active group): in `groupId` when that pane is there, else
 * the focused pane, else the first; with no panes it is the first pane. A terminal already open anywhere is shown where it
 * is. Focus stays (voice never follows a terminal), except that a first pane is focused.
 */
export function openTerminal(state: SplitState, tabId: string, groupId?: string | null): SplitState {
  const existing = groupOfTab(state, tabId)
  if (existing) {
    if (state.groups[existing]!.activeTabId === tabId) return state
    return { ...state, groups: { ...state.groups, [existing]: withActive(state.groups[existing]!, tabId) } }
  }
  const leaves = leafIds(state.layout)
  const target = [groupId, state.focusedGroupId, leaves[0]].find((id): id is string => !!id && !!state.groups[id] && leaves.includes(id))
  if (!target || !state.layout) {
    const id = newGroupId()
    return { groups: { [id]: { id, activeTabId: tabId, tabOrder: [tabId], recentTabIds: [tabId] } }, layout: { type: 'leaf', groupId: id }, focusedGroupId: id }
  }
  const group = state.groups[target]!
  return { ...state, groups: { ...state.groups, [target]: withActive({ ...group, tabOrder: [...group.tabOrder, tabId] }, tabId) } }
}

/** One tab becomes another in its place in the same pane (a terminal tab becoming its agent's chat, as Orca's tab flips its
 *  view in place). Another tab already showing `nextId` gives way. */
export function replaceTab(state: SplitState, tabId: string, nextId: string): SplitState {
  const target = groupOfTab(state, tabId)
  if (!target || tabId === nextId) return state
  const elsewhere = groupOfTab(state, nextId)
  const base = elsewhere && elsewhere !== target ? closeTab(state, nextId) : state
  const group = base.groups[target]
  if (!group) return base
  const swap = (id: string) => (id === tabId ? nextId : id)
  const tabOrder = [...new Set(group.tabOrder.map(swap))]
  const recentTabIds = [...new Set((group.recentTabIds ?? []).map(swap))]
  return { ...base, groups: { ...base.groups, [target]: { ...group, tabOrder, recentTabIds, activeTabId: group.activeTabId && swap(group.activeTabId) } } }
}

/**
 * Open a file beside the chat that named it (Orca: resolveEditorLinkOpenPlacement). A view of the file already open
 * anywhere is shown where it is; else Orca's ranking around the source pane (a neighbour showing a file first, then any
 * neighbour by side: right, left, below, above); when that leaves only the source pane, the source splits right. Focus
 * stays where it was. `sourceGroupId`: the pane whose chat named it (the focused pane when not given).
 */
export function openFileBeside(state: SplitState, tabId: string, sourceGroupId?: string | null): SplitState {
  const existing = groupOfTab(state, tabId)
  if (existing) {
    if (state.groups[existing]!.activeTabId === tabId) return state
    return { ...state, groups: { ...state.groups, [existing]: withActive(state.groups[existing]!, tabId) } }
  }
  if (!state.layout) {
    const id = newGroupId()
    return { groups: { [id]: { id, activeTabId: tabId, tabOrder: [tabId], recentTabIds: [tabId] } }, layout: { type: 'leaf', groupId: id }, focusedGroupId: id }
  }
  const leaves = leafIds(state.layout)
  const source = [sourceGroupId, state.focusedGroupId, leaves[0]].find((id): id is string => !!id && !!state.groups[id] && leaves.includes(id))
  if (!source) return state
  // Fire on top: with nothing open, the file fills the empty pane, as it fills a floor with no pane.
  if (emptyFloor(state)) return { ...state, groups: { ...state.groups, [source]: withActive({ ...state.groups[source]!, tabOrder: [tabId] }, tabId) } }
  const groups = Object.values(state.groups)
  const facts = new Map(groups.map((group) => [group.id, { hasMatchingDestination: false, showsDestinationSurface: isFileTab(group.activeTabId) }]))
  let target = pickAdjacentLinkOpenGroupId({ layout: state.layout, groups, sourceGroupId: source, facts })
  if (!target || target === source) {
    const placement = resolveLinkOpenSidePlacement({ layout: state.layout, groups, sourceGroupId: source })
    if (placement && 'split' in placement) {
      const id = newGroupId()
      return {
        groups: { ...state.groups, [id]: { id, activeTabId: tabId, tabOrder: [tabId], recentTabIds: [tabId] } },
        layout: replaceLeaf(state.layout, source, buildSplitNode(source, id, 'horizontal', 'second')),
        focusedGroupId: state.focusedGroupId
      }
    }
    target = placement && 'groupId' in placement ? placement.groupId : source
  }
  const group = state.groups[target]!
  const next = withActive({ ...group, tabOrder: [...group.tabOrder, tabId] }, tabId)
  return { ...state, groups: { ...state.groups, [target]: next } }
}

/** A previously saved tab without a preview marker is a permanent tab. */
export function openPreview(state: SplitState, tabId: string, from?: string | null, inPane: boolean | 'view' = false): SplitState {
  const existing = groupOfTab(state, tabId)
  let next = inPane === 'view' ? openFileInView(state, tabId)
    : inPane && from ? openFileInPane(state, tabId, from) : openFileBeside(state, tabId, from)
  const target = groupOfTab(next, tabId)
  if (existing || !target) return next
  const previous = next.groups[target]!.previewFileId
  if (previous && next.groups[target]!.tabOrder.includes(previous)) next = removeTab(next, previous)
  return { ...next, groups: { ...next.groups, [target]: { ...next.groups[target]!, previewFileId: tabId } } }
}

export function makeFilePermanent(state: SplitState, tabId: string): SplitState {
  const group = groupOfTab(state, tabId)
  if (!group || state.groups[group]!.previewFileId !== tabId) return state
  return { ...state, groups: { ...state.groups, [group]: { ...state.groups[group]!, previewFileId: undefined } } }
}

export function toggleFilePin(state: SplitState, tabId: string): SplitState {
  const id = groupOfTab(state, tabId)
  if (!id || !isFileTab(tabId)) return state
  const group = state.groups[id]!
  const pins = group.pinnedFileIds ?? []
  const pinnedFileIds = pins.includes(tabId) ? pins.filter(tab => tab !== tabId) : [...pins,tabId]
  return { ...state, groups: { ...state.groups, [id]: { ...group, pinnedFileIds,
    ...(group.previewFileId === tabId ? {previewFileId: undefined} : {}) } } }
}

export function closeTab(state: SplitState, tabId: string): SplitState {
  return removeTab(state, tabId)
}

/** Where a drag ends: a pane's edge (a split), its body, or beside a tab on its strip (where its bar showed). */
export type TabDropTarget = { groupId: string; zone: TabDropZone; insert?: TabInsertion }

/** A drag's end: Orca's commitTabDragDrop (packages/orca-sidebar/src/tabs.ts commitDrop) decides the move, its tab order,
 *  the active tabs and the active group; then Fire's own rules on top. */
export function dropTab(state: SplitState, drag: TabDragItemData, target: TabDropTarget): SplitState {
  const tabId = drag.unifiedTabId
  if (!state.groups[target.groupId] || !state.layout) return state
  const from = groupOfTab(state, tabId)
  if (!from) return dropFromRows(state, tabId, target)
  const ws = commitDrop(toOrca(state), tabId, { groupId: target.groupId, zone: target.zone, ...(target.insert ? { insert: target.insert } : {}) })
  if (!ws) return state
  let next = fromOrca(state, ws)
  const to = groupOfTab(next, tabId)
  // Fire on top: a pinned file stays pinned in the pane it lands in.
  if (to && to !== from) {
    const pinned = state.groups[from]!.pinnedFileIds?.includes(tabId)
    next = withoutMarks(next, from, tabId)
    if (pinned) next = { ...next, groups: { ...next.groups, [to]: { ...next.groups[to]!, pinnedFileIds: [...(next.groups[to]!.pinnedFileIds ?? []), tabId] } } }
  }
  // Fire on top: a dragged file or terminal keeps focus where it was (voice never follows one); a chat takes it with it.
  if (!isChatTab(tabId) && state.focusedGroupId && next.groups[state.focusedGroupId]) next = { ...next, focusedGroupId: state.focusedGroupId }
  return next
}

/** Fire on top: a chat dragged in from the side panel's rows is in no pane yet (Orca's panes take only their own tabs):
 *  on a pane's body or strip it joins that pane where the bar showed, on an edge it splits there; it takes focus. */
function dropFromRows(without: SplitState, tabId: string, target: TabDropTarget): SplitState {
  if (!without.layout) return without
  const keep = !isChatTab(tabId) && without.focusedGroupId ? without.focusedGroupId : null
  if (target.zone === 'center') {
    const group = without.groups[target.groupId]
    // A drop on the strip goes where its bar showed (Orca's tab-insertion); on the body, after the last tab.
    const beside = target.insert ? group.tabOrder.indexOf(target.insert.tabId) : -1
    const at = beside < 0 ? group.tabOrder.length : beside + (target.insert!.side === 'right' ? 1 : 0)
    const tabOrder = [...group.tabOrder.slice(0, at), tabId, ...group.tabOrder.slice(at)]
    const next = withActive({ ...group, tabOrder }, tabId)
    return { ...without, focusedGroupId: keep ?? next.id, groups: { ...without.groups, [next.id]: next } }
  }
  const id = newGroupId()
  const direction = target.zone === 'left' || target.zone === 'right' ? 'horizontal' : 'vertical'
  const position = target.zone === 'left' || target.zone === 'up' ? 'first' : 'second'
  return {
    ...without,
    groups: { ...without.groups, [id]: { id, activeTabId: tabId, tabOrder: [tabId], recentTabIds: [tabId] } },
    layout: replaceLeaf(without.layout, target.groupId, buildSplitNode(target.groupId, id, direction, position)),
    focusedGroupId: keep ?? id
  }
}

/** One divider's drag: only the split it belongs to (its node path) takes the new ratio (Orca 1.4.301's
 *  setTabGroupSplitRatio). A path that names no split, or a ratio that didn't change, leaves the state as it was. */
export function setRatio(state: SplitState, nodePath: string, ratio: number): SplitState {
  if (!state.layout) return state
  const path = nodePath ? nodePath.split('.') : []
  let node: TabGroupLayoutNode | undefined = state.layout
  for (const segment of path) node = node?.type === 'split' && (segment === 'first' || segment === 'second') ? node[segment] : undefined
  if (!node || node.type !== 'split' || (node.ratio ?? 0.5) === ratio) return state
  return { ...state, layout: updateSplitRatio(state.layout, path, ratio) }
}

/** Drop tabs whose chat Orca no longer lists (Orca prunes layouts whose groups are gone the same way). A file tab stays
 *  while the chat that names it is known (`owners`: also a hidden chat, whose files stay readable); a terminal tab is no
 *  chat's and stays (its pane closes it when its app says it stopped). */
export function prune(state: SplitState, known: ReadonlySet<string>, owners: ReadonlySet<string> = known): SplitState {
  let next = state
  for (const group of Object.values(state.groups)) {
    for (const tabId of group.tabOrder) {
      if (isTerminalTab(tabId)) continue
      const owner = parseFileTab(tabId)?.sessionId ?? chatOfBrowserTab(tabId)
      if (owner !== null ? !owners.has(owner) && !known.has(owner) : !known.has(tabId)) next = removeTab(next, tabId)
    }
  }
  return keepEmptied(state, next)
}

/** Close every other tab of a kind in a pane (Orca's "Close Others", for file tabs: chats are hidden, never closed by it). */
export function closeOtherFiles(state: SplitState, tabId: string): SplitState {
  const groupId = groupOfTab(state, tabId)
  if (!groupId) return state
  let next = state
  for (const other of state.groups[groupId]!.tabOrder) if (other !== tabId && isFileTab(other) && !state.groups[groupId]!.pinnedFileIds?.includes(other)) next = removeTab(next, other)
  return next
}

export function leafIds(node: TabGroupLayoutNode | null): string[] {
  if (!node) return []
  return node.type === 'leaf' ? [node.groupId] : [...leafIds(node.first), ...leafIds(node.second)]
}

/** A saved layout is used only if its tree and groups agree. */
export function validSplit(value: unknown): SplitState | null {
  if (!value || typeof value !== 'object') return null
  const v = value as SplitState
  if (!v.groups || typeof v.groups !== 'object' || !v.layout) return null
  const leaves = leafIds(v.layout)
  // A workspace's only pane may be empty (Orca keeps it when its last tab closes); every other pane holds a tab.
  if (leaves.length === 0 || leaves.some((id) => !Array.isArray(v.groups[id]?.tabOrder) || (leaves.length > 1 && !v.groups[id]!.tabOrder.length))) return null
  if (Object.keys(v.groups).length !== leaves.length) return null
  const focusedGroupId = v.focusedGroupId && v.groups[v.focusedGroupId] ? v.focusedGroupId : leaves[0]
  return { groups: v.groups, layout: v.layout, focusedGroupId, ...(v.botMemory && typeof v.botMemory === 'object' ? { botMemory: v.botMemory } : {}) }
}
