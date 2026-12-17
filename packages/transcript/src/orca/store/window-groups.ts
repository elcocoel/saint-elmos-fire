// Fire host file: Orca's windows as groups side by side in Fire's one window (several
// workspaces and bots open at once, each in its own visible container, to talk to several bots and review them).
// Who holds what is Orca 1.4.310's own window ownership (packages/orca-windows: claims, Open in New Window, Move Back to
// Main Window, a gone item's windows), each of Orca's windows drawn as a group:
//
//   - The main group is Orca's main window: it holds no claim and shows the workspace (or bot) last opened in it.
//   - Every other group holds one claim, one workspace or one bot; a workspace, or a bot, sits in one group at a time.
//   - Opening a workspace, a bot or a chat: the group that shows it takes focus; else it opens in a new group beside
//     (a press never replaces or removes a group, a bot's least of all). Only a main group
//     that shows nothing yet shows it in place.
//   - Open Beside (Orca's Open in New Window): a new group on the right, holding it; where it already shows, that group
//     takes focus (Orca's Show Window).
//   - A group's close is Orca's Move Back to Main Window: the claim is released and the group closes. Every group has
//     one, the main group too: the user sees groups, not which of them is Orca's main window. Its neighbour then takes
//     its place (closeEmpty's hand-over). The last group stays.
//   - A workspace that is gone closes its group (Orca's dropClaimsForItemGone); the main group then shows nothing.
//
// Inside a group everything is the workspace's own layout as before (split-model.ts, one per workspace). The groups sit
// in a layout of their own, Orca's split tree with a group in each leaf, so they resize as panes do.
import type { TabGroupLayoutNode } from '../shared/tab-types'
import { moveGroupLeafBeside, removeGroupLayoutLeaf, updateSplitRatio } from '../shared/workspace-layout/tab-group-layout-tree'
import {
  MAIN_WINDOW_KEY,
  assignGroup,
  claimOf,
  claimWorkspace,
  ownerOf,
  releaseGroup,
  restoreWindows,
  sameLayout,
  workspaceGone,
  type GroupClaim,
  type WindowClaims,
} from '@elmo/orca-windows/generated/windows'

export { MAIN_WINDOW_KEY, claimWorkspace, sameLayout, type GroupClaim }
export const MAIN_GROUP = MAIN_WINDOW_KEY

export type WindowGroups = Readonly<{
  /** What the main group shows (Orca's main window's active workspace or bot); null before anything is opened. */
  main: GroupClaim | null
  /** The other groups' claims, as Orca keeps its windows' (one claim each). */
  windows: readonly WindowClaims[]
  /** The groups side by side: a split tree whose leaves are group keys, the main group's first until the user moves one. */
  layout: TabGroupLayoutNode
  focused: string
}>

export const ONE_GROUP: WindowGroups = { main: null, windows: [], layout: { type: 'leaf', groupId: MAIN_GROUP }, focused: MAIN_GROUP }

export function groupKeys(state: WindowGroups): string[] {
  const out: string[] = []
  const walk = (node: TabGroupLayoutNode) => { if (node.type === 'leaf') out.push(node.groupId); else { walk(node.first); walk(node.second) } }
  walk(state.layout)
  return out
}

/** What a group shows. */
export function claimIn(state: WindowGroups, key: string): GroupClaim | null {
  return key === MAIN_GROUP ? state.main : claimOf(state.windows, key)
}

/** The workspace whose layout a group shows, or null. */
export function workspaceIn(state: WindowGroups, key: string): string | null {
  const claim = claimIn(state, key)
  return claim ? claimWorkspace(claim) : null
}

/** The group showing this layout (a bot and its home are one layout), or null. */
export function groupOf(state: WindowGroups, claim: GroupClaim): string | null {
  return ownerOf(state.windows, claim) ?? (state.main && sameLayout(state.main, claim) ? MAIN_GROUP : null)
}

/** Groups side by side in this order, each an equal share (Orca's split tree, built from the right). */
function row(keys: readonly string[]): TabGroupLayoutNode {
  const [first, ...rest] = keys
  if (!rest.length) return { type: 'leaf', groupId: first! }
  return { type: 'split', direction: 'horizontal', first: { type: 'leaf', groupId: first! }, second: row(rest), ratio: 1 / keys.length }
}

/** A plain row, left to right (the arrangement Fire builds); a group the user moved above or below another is not. */
function isRow(node: TabGroupLayoutNode): boolean {
  return node.type === 'leaf' || (node.direction === 'horizontal' && node.first.type === 'leaf' && isRow(node.second))
}

/** The same claim: the same workspace, or the same bot on the same home. */
export function sameClaim(a: GroupClaim | null, b: GroupClaim | null): boolean {
  if (!a || !b || a.kind !== b.kind) return a === b
  return a.kind === 'bot' ? b.kind === 'bot' && a.botId === b.botId && a.homeWorkspaceKey === b.homeWorkspaceKey
    : b.kind === 'workspace' && a.workspaceKey === b.workspaceKey
}

function focus(state: WindowGroups, key: string): WindowGroups {
  return state.focused === key ? state : { ...state, focused: key }
}

/** The group shows `claim` instead of what it showed. */
function show(state: WindowGroups, key: string, claim: GroupClaim): WindowGroups {
  if (key === MAIN_GROUP) {
    return sameClaim(state.main, claim) ? state : { ...state, main: claim }
  }
  if (sameClaim(claimOf(state.windows, key), claim)) return state
  return closeGroups({ ...state, windows: assignGroup(state.windows, key, claim).windows }, [])
}

/** The groups Orca closed leave the row; focus goes to the group on their left. */
function closeGroups(state: WindowGroups, closed: readonly string[]): WindowGroups {
  const open = new Set([MAIN_GROUP, ...state.windows.map((entry) => entry.windowKey)])
  let layout = state.layout
  let focused = state.focused
  const keys = groupKeys(state)
  for (const key of keys) {
    if (open.has(key) && !closed.includes(key)) continue
    if (focused === key) {
      const left = keys.slice(0, keys.indexOf(key)).reverse().find((other) => open.has(other) && !closed.includes(other))
      focused = left ?? MAIN_GROUP
    }
    layout = removeGroupLayoutLeaf(layout, key) ?? { type: 'leaf', groupId: MAIN_GROUP }
  }
  return layout === state.layout && focused === state.focused ? state : { ...state, layout, focused }
}

/** A workspace, a bot or a chat opened, from the sidebar (a workspace's row, a chat's row, a bot's row), an agent or a
 *  hand-off: the group showing it takes focus; else it opens in a new group beside (Open Beside). No group is ever
 *  replaced, a bot's least of all; only a main
 *  group that shows nothing yet shows it in place. */
export function openIn(state: WindowGroups, claim: GroupClaim): WindowGroups {
  const at = groupOf(state, claim)
  if (at) {
    // A bot opened on its home's group, or its home on the bot's: one layout, named by what was opened last.
    const held = claimIn(state, at)!
    return focus(held.kind === claim.kind ? state : show(state, at, claim), at)
  }
  if (!claimIn(state, state.focused)) return show(state, state.focused, claim)
  return openBeside(state, claim)
}

/** A press on a workspace in the sidebar: as every open, `openIn` (it never replaces a group). */
export const pressIn = openIn

function nextKey(state: WindowGroups): string {
  const taken = new Set(groupKeys(state))
  let n = 2
  while (taken.has(`w${n}`)) n += 1
  return `w${n}`
}

/** Open Beside (Orca's Open in New Window): a new group on the right holding it, focused; where it shows, that group. */
export function openBeside(state: WindowGroups, claim: GroupClaim): WindowGroups {
  const at = groupOf(state, claim)
  if (at) return focus(state, at)
  const key = nextKey(state)
  const change = assignGroup(state.windows, key, claim)
  if (!change.windows.some((entry) => entry.windowKey === key)) return state
  const keys = [...groupKeys(state).filter((other) => !change.closed.includes(other)), key]
  // A row stays a row of equal shares; an arrangement the user made keeps its place, the new group on its right.
  const layout = isRow(state.layout) ? row(keys)
    : { type: 'split' as const, direction: 'horizontal' as const, ratio: 1 - 1 / keys.length,
      first: change.closed.reduce<TabGroupLayoutNode>((node, gone) => removeGroupLayoutLeaf(node, gone) ?? node, state.layout),
      second: { type: 'leaf' as const, groupId: key } }
  return { ...state, windows: change.windows, layout, focused: key }
}

/** A group's close (Orca's Move Back to Main Window): its claim is released and the group closes, wherever it sits; the
 *  main group hands its place to its neighbour. The last group stays. */
export function moveBack(state: WindowGroups, key: string): WindowGroups {
  if (key === MAIN_GROUP) {
    const handed = handOver(state)
    if (!handed) return state
    return isRow(state.layout) ? { ...handed.groups, layout: row(groupKeys(handed.groups)) } : handed.groups
  }
  if (!state.windows.some((entry) => entry.windowKey === key)) return state
  const change = releaseGroup(state.windows, key)
  const keys = groupKeys(state).filter((other) => other !== key && !change.closed.includes(other))
  const left = groupKeys(state).slice(0, groupKeys(state).indexOf(key)).reverse().find((other) => keys.includes(other))
  const layout = isRow(state.layout) ? row(keys)
    : [key, ...change.closed].reduce<TabGroupLayoutNode>((node, gone) => removeGroupLayoutLeaf(node, gone) ?? node, state.layout)
  return { ...state, windows: change.windows, layout, focused: state.focused === key ? left ?? MAIN_GROUP : state.focused }
}

/** A group dragged by its name strip to a side of another group: its leaf leaves the tree and splits the other's, Orca's
 *  moveGroupLeafBeside, as a tab dragged to a pane's edge does. It takes focus. */
export function moveGroup(state: WindowGroups, key: string, beside: string, side: 'left' | 'right' | 'up' | 'down'): WindowGroups {
  const keys = groupKeys(state)
  if (key === beside || !keys.includes(key) || !keys.includes(beside)) return state
  let layout: TabGroupLayoutNode
  if (isRow(state.layout) && (side === 'left' || side === 'right')) {
    // Along a row the groups keep a row of equal shares, in the new order.
    const order = keys.filter((other) => other !== key)
    order.splice(order.indexOf(beside) + (side === 'right' ? 1 : 0), 0, key)
    if (order.every((other, i) => other === keys[i])) return focus(state, key)
    layout = row(order)
  } else {
    layout = moveGroupLeafBeside(state.layout, key, beside, side)
  }
  return { ...state, layout, focused: key }
}

/** A group whose last tab closed closes (as Orca's window closes with its last tab), its space going to its neighbours,
 *  wherever it sits; the last group stays. Any group but the main one releases its claim; the main group, which Orca
 *  never closes, takes the claim and the place of its neighbour (the next group in order, else the one before), so the
 *  main group's own place goes to its neighbours too.
 *  `heir`: the group the main group's panes now come from, for the store to move its layout. */
export function closeEmpty(state: WindowGroups, key: string): { groups: WindowGroups; heir: string | null } {
  const keys = groupKeys(state)
  if (keys.length < 2 || !keys.includes(key)) return { groups: state, heir: null }
  if (key !== MAIN_GROUP) {
    const change = releaseGroup(state.windows, key)
    return { groups: closeGroups({ ...state, windows: change.windows }, [key, ...change.closed]), heir: null }
  }
  return handOver(state) ?? { groups: state, heir: null }
}

/** The main group closes: its neighbour takes over, the group after it in the window's order, or before it when the main
 *  group is last (the user may have moved it anywhere, moveGroup). Null: there is no other group. */
function handOver(state: WindowGroups): { groups: WindowGroups; heir: string } | null {
  const keys = groupKeys(state)
  if (keys.length < 2) return null
  const at = keys.indexOf(MAIN_GROUP)
  const heir = keys[at + 1] ?? keys[at - 1]!
  const claim = claimOf(state.windows, heir)
  const change = releaseGroup(state.windows, heir)
  const rename = (node: TabGroupLayoutNode): TabGroupLayoutNode => node.type === 'leaf'
    ? (node.groupId === heir ? { ...node, groupId: MAIN_GROUP } : node)
    : { ...node, first: rename(node.first), second: rename(node.second) }
  const layout = rename(removeGroupLayoutLeaf(state.layout, MAIN_GROUP) ?? { type: 'leaf', groupId: heir })
  const focused = state.focused === heir || state.focused === MAIN_GROUP ? MAIN_GROUP : state.focused
  const next = closeGroups({ ...state, main: claim, windows: change.windows, layout, focused }, change.closed)
  return { groups: next, heir }
}

export function focusGroup(state: WindowGroups, key: string): WindowGroups {
  return groupKeys(state).includes(key) ? focus(state, key) : state
}

/** One divider between groups dragged (a node path of the groups' tree, as the panes' dividers give it). */
export function setGroupsRatio(state: WindowGroups, nodePath: string, ratio: number): WindowGroups {
  const path = nodePath ? nodePath.split('.') : []
  let node: TabGroupLayoutNode | undefined = state.layout
  for (const segment of path) node = node?.type === 'split' && (segment === 'first' || segment === 'second') ? node[segment] : undefined
  if (!node || node.type !== 'split' || (node.ratio ?? 0.5) === ratio) return state
  return { ...state, layout: updateSplitRatio(state.layout, path, ratio) }
}

/** Claims made before the tree said what each workspace is (a group restored from a browser that kept only the shown
 *  workspace, or from a build before bots had groups): a workspace that `lookup` now names as a bot's home is claimed as
 *  that bot, Orca's claim kind for it, so its group draws the bot's page. The layout is the same one; nothing moves. */
export function reclaimBots(state: WindowGroups, lookup: (workspace: string) => GroupClaim | null): WindowGroups {
  let next = state
  for (const key of groupKeys(state)) {
    const claim = claimIn(next, key)
    if (claim?.kind !== 'workspace') continue
    const now = lookup(claim.workspaceKey)
    if (now?.kind === 'bot' && sameLayout(now, claim)) next = show(next, key, now)
  }
  return next
}

/** A group shows another workspace or bot in place of what it showed (split-store's `separate`: a group whose claim
 *  names none of the tabs it holds). Nothing else changes; a claim another group holds is left alone. */
export function reclaimGroup(state: WindowGroups, key: string, claim: GroupClaim): WindowGroups {
  if (!groupKeys(state).includes(key)) return state
  const at = groupOf(state, claim)
  return at && at !== key ? state : show(state, key, claim)
}

/** Workspaces that are gone (`present` says which are listed): their groups close, and the main group shows nothing. */
export function dropGone(state: WindowGroups, present: (workspace: string) => boolean): WindowGroups {
  let windows = state.windows
  const closed: string[] = []
  for (const entry of state.windows) {
    const claim = claimOf(windows, entry.windowKey)
    if (!claim || present(claimWorkspace(claim))) continue
    const key = claim.kind === 'bot' ? claim.homeWorkspaceKey : claim.workspaceKey
    const change = workspaceGone(windows, key)
    windows = change.windows
    closed.push(...change.closed)
  }
  const main = state.main && !present(claimWorkspace(state.main)) ? null : state.main
  if (windows === state.windows && main === state.main) return state
  return closeGroups({ ...state, windows, main }, closed)
}

/** Saved groups, used only where Orca's codec accepts each claim; the row keeps the saved shares when it still fits. */
export function validWindowGroups(value: unknown): WindowGroups | null {
  if (!value || typeof value !== 'object') return null
  const v = value as { main?: unknown; windows?: unknown; layout?: unknown; focused?: unknown }
  const windows = restoreWindows(v.windows)
  const mainRaw = v.main as GroupClaim | null | undefined
  const main = mainRaw && typeof mainRaw === 'object' && (
    (mainRaw.kind === 'workspace' && typeof mainRaw.workspaceKey === 'string' && mainRaw.workspaceKey) ||
    (mainRaw.kind === 'bot' && typeof mainRaw.botId === 'string' && typeof mainRaw.homeWorkspaceKey === 'string'))
    ? mainRaw : null
  const kept = main ? windows.filter((entry) => !sameLayout(claimOf([entry], entry.windowKey)!, main)) : windows
  const keys = [MAIN_GROUP, ...kept.map((entry) => entry.windowKey)]
  const saved = v.layout as TabGroupLayoutNode | undefined
  const leaves: string[] = []
  const walk = (node: unknown): boolean => {
    const n = node as TabGroupLayoutNode | undefined
    if (!n || typeof n !== 'object') return false
    if (n.type === 'leaf') { leaves.push(n.groupId); return typeof n.groupId === 'string' }
    return n.type === 'split' && walk(n.first) && walk(n.second)
  }
  const layout = saved && walk(saved) && leaves.length === keys.length &&
    keys.every((key) => leaves.includes(key)) ? saved : row(keys)
  const focused = typeof v.focused === 'string' && keys.includes(v.focused) ? v.focused : MAIN_GROUP
  return { main, windows: kept, layout, focused }
}
