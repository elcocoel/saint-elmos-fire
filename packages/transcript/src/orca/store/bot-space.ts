// Fire host file: where an Orca bot's chats open. The one place this choice lives and it is not the full
// swap: a bot opens in its own pane (Home pinned first, side chats as tabs, its last chat remembered); the rest of the
// layout stays. With one pane open it looks exactly like Orca.
//
// Orca 1.4.301 gives each workspace its own tabs and splits, and a bot is a workspace: opening a bot swaps the whole
// centre to the bot's tabs, on its last active tab (openBotWorkspace, lib/bot-home-open.ts), Home pinned first
// (installBotHomeTabPlacement, components/bots/bot-home-tab-placement.ts). Fire keeps one layout across workspaces, so
// the swap happens inside one pane:
//
//   - A bot's chat opens in the bot's pane; a pane already showing the bot is focused, nothing else moves.
//   - A bot with no pane (never opened, or its pane closed since) takes the focused pane: with one pane open that is
//     exactly Orca's swap, and no other pane moves. What that pane showed is remembered and comes back: another bot's
//     tabs when that bot is opened again, ordinary chats when one of them is opened while no other pane takes them.
//   - The bot's pane holds the chats Orca has open for it (its tab list), Home first; a chat Orca opens for the bot
//     (a side chat the bot starts) joins its pane, as it joins the bot's tabs in Orca.
//   - An ordinary chat never joins a bot's pane: it goes to another pane, else the pane goes back to what it showed.
import type { TabGroup } from '../shared/tab-types'
import type { SplitState } from './split-model'

/** A bot chat's bot: its id, its Home Chat, and the chats Orca has open for it, in its tab order. */
export type BotOfTab = Readonly<{ bot: string; home: string | null; open: readonly string[] }>
/** Which bot a tab belongs to; null for an ordinary chat or a file. */
export type BotLookup = (tabId: string) => BotOfTab | null

/** What a pane showed, kept while it shows something else. */
export type PaneMemory = Readonly<{ tabOrder: string[]; activeTabId: string | null; recentTabIds?: string[] }>

/** A pane, as the bot space sees it: whose pane it is, and what it showed before it became that bot's. */
export type BotPaneGroup = TabGroup & { bot?: string; away?: PaneMemory }

/** The split state with each bot's last tabs, kept for when its pane opens again. */
export type BotSpaceState = SplitState & { botMemory?: Readonly<Record<string, PaneMemory>> }

const groupsOf = (state: SplitState) => state.groups as Readonly<Record<string, BotPaneGroup>>

export function botPaneOf(state: SplitState, bot: string): string | null {
  for (const group of Object.values(groupsOf(state))) if (group.bot === bot) return group.id
  return null
}

function groupWith(state: SplitState, tabId: string): string | null {
  for (const group of Object.values(state.groups)) if (group.tabOrder.includes(tabId)) return group.id
  return null
}

function active(group: BotPaneGroup, tabId: string): BotPaneGroup {
  const recent = (group.recentTabIds ?? []).filter((id) => id !== tabId)
  return { ...group, activeTabId: tabId, recentTabIds: [...recent, tabId] }
}

/** Home first among the pane's tabs, as Orca keeps it (botHomeTabMove). */
export function homeFirst(group: BotPaneGroup, home: string | null): BotPaneGroup {
  if (!home || group.tabOrder[0] === home || !group.tabOrder.includes(home)) return group
  return { ...group, tabOrder: [home, ...group.tabOrder.filter((id) => id !== home)] }
}

function memoryOf(group: BotPaneGroup): PaneMemory {
  return { tabOrder: group.tabOrder, activeTabId: group.activeTabId, recentTabIds: group.recentTabIds }
}

/** The pane's tabs elsewhere leave their panes (a chat sits in one pane); a pane emptied by that leaves the layout. */
function takeFromOthers(state: BotSpaceState, keep: string, tabs: readonly string[], remove: RemoveTab): BotSpaceState {
  let next = state
  for (const tab of tabs) {
    const at = groupWith(next, tab)
    if (at && at !== keep) next = remove(next, tab) as BotSpaceState
  }
  return next
}

type RemoveTab = (state: SplitState, tabId: string) => SplitState
type NewId = () => string

/** The focused pane becomes `info.bot`'s pane, on `tabId`, else the bot's last chat, else Home. */
function claimPane(state: BotSpaceState, info: BotOfTab, tabId: string | null, remove: RemoveTab, newId: NewId): BotSpaceState {
  const memory = state.botMemory?.[info.bot]
  const seed = [...new Set([...info.open, ...(memory?.tabOrder ?? []).filter((id) => info.open.includes(id)),
    ...(tabId ? [tabId] : [])])]
  if (!seed.length) return state
  const landing = tabId ?? (memory?.activeTabId && seed.includes(memory.activeTabId) ? memory.activeTabId
    : info.home && seed.includes(info.home) ? info.home : seed[0])
  const focusedId = state.focusedGroupId && state.groups[state.focusedGroupId] ? state.focusedGroupId : null
  let next = state
  let botMemory = { ...(state.botMemory ?? {}) }
  let away: PaneMemory | undefined
  let id: string
  if (!focusedId || !state.layout) {
    id = newId()
    next = { ...state, layout: { type: 'leaf', groupId: id }, groups: {} }
  } else {
    id = focusedId
    const was = groupsOf(state)[id]!
    if (was.bot) {
      botMemory = { ...botMemory, [was.bot]: memoryOf(was) }
      away = was.away
    } else {
      away = memoryOf(was)
    }
  }
  // Placeholder so taking tabs from other panes never empties this one out of the layout.
  next = { ...next, groups: { ...next.groups, [id]: { id, activeTabId: null, tabOrder: ['\u0000'], bot: info.bot } as BotPaneGroup } }
  next = takeFromOthers(next, id, seed, remove)
  const recent = (memory?.recentTabIds ?? []).filter((tab) => seed.includes(tab) && tab !== landing)
  const group = homeFirst({ id, tabOrder: seed, activeTabId: landing, recentTabIds: [...recent, landing], bot: info.bot,
    ...(away ? { away } : {}) }, info.home)
  return { ...next, groups: { ...next.groups, [id]: group }, focusedGroupId: id, botMemory }
}

/** A bot's chat: shown where it is, else in its bot's pane, else the focused pane becomes the bot's. */
export function openBotChat(state: BotSpaceState, tabId: string, info: BotOfTab, remove: RemoveTab, newId: NewId): BotSpaceState {
  const at = groupWith(state, tabId)
  const pane = botPaneOf(state, info.bot)
  if (at && (at === pane || !pane)) {
    const group = homeFirst(active(groupsOf(state)[at]!, tabId), info.bot === groupsOf(state)[at]!.bot ? info.home : null)
    return { ...state, focusedGroupId: at, groups: { ...state.groups, [at]: group } }
  }
  if (pane) {
    let next = at ? remove(state, tabId) as BotSpaceState : state
    const group = groupsOf(next)[pane]!
    const tabOrder = group.tabOrder.includes(tabId) ? group.tabOrder : [...group.tabOrder, tabId]
    next = { ...next, focusedGroupId: pane, groups: { ...next.groups, [pane]: homeFirst(active({ ...group, tabOrder }, tabId), info.home) } }
    return next
  }
  return claimPane(state, info, tabId, remove, newId)
}

/** A bot row's click (openBotWorkspace): its pane takes focus, else the focused pane becomes its pane on its last chat. */
export function openBot(state: BotSpaceState, info: BotOfTab, remove: RemoveTab, newId: NewId): BotSpaceState {
  const pane = botPaneOf(state, info.bot)
  if (pane) return state.focusedGroupId === pane ? state : { ...state, focusedGroupId: pane }
  return claimPane(state, info, null, remove, newId)
}

/** An ordinary chat while a bot's pane has focus: another pane takes it, else this pane goes back to what it showed.
 *  Null when the focused pane is not a bot's (the ordinary rule applies). */
export function openPlainChat(state: BotSpaceState, tabId: string): BotSpaceState | null {
  const focused = state.focusedGroupId ? groupsOf(state)[state.focusedGroupId] : undefined
  if (!focused?.bot || groupWith(state, tabId)) return null
  const other = Object.values(groupsOf(state)).find((group) => !group.bot)
  if (other) {
    const group = active({ ...other, tabOrder: [...other.tabOrder, tabId] }, tabId)
    return { ...state, focusedGroupId: other.id, groups: { ...state.groups, [other.id]: group } }
  }
  const botMemory = { ...(state.botMemory ?? {}), [focused.bot]: memoryOf(focused) }
  const back = focused.away
  const tabOrder = [...(back?.tabOrder ?? []).filter((id) => !groupWith(state, id)), tabId]
  const group: BotPaneGroup = { id: focused.id, tabOrder, activeTabId: tabId,
    recentTabIds: [...(back?.recentTabIds ?? []).filter((id) => tabOrder.includes(id) && id !== tabId), tabId] }
  return { ...state, botMemory, groups: { ...state.groups, [focused.id]: group } }
}

/** A bot's pane that has tabs has one selected: the last one it had that is still there, else Home, else the first. */
function withSelected(group: BotPaneGroup, home: string | null, memory: PaneMemory | undefined): BotPaneGroup {
  const has = (tab: string | null | undefined): tab is string => !!tab && group.tabOrder.includes(tab)
  if (!group.tabOrder.length || has(group.activeTabId)) return group
  const last = [...(memory?.recentTabIds ?? []), memory?.activeTabId, ...(group.recentTabIds ?? [])].reverse()
  return active(group, last.find(has) ?? (has(home) ? home : group.tabOrder[0]!))
}

/** The bots' panes `after` lost their chats at once keep in memory what they showed `before`: a tree read while its app
 *  was starting lists none of them, and the next one lists them again. */
export function keepEmptied(before: BotSpaceState, after: BotSpaceState): BotSpaceState {
  let botMemory = after.botMemory
  for (const group of Object.values(groupsOf(before))) {
    if (group.bot && group.tabOrder.length && !after.groups[group.id]?.tabOrder.length) botMemory = { ...botMemory, [group.bot]: memoryOf(group) }
  }
  return botMemory === after.botMemory ? after : { ...after, botMemory }
}

/** Orca's tab list for each bot with a pane: a chat Orca opened for the bot and no pane shows joins the bot's pane,
 *  Home stays first, and a pane with tabs has one selected. `bots` is every bot's facts, by bot id. */
export function syncBotPanes(state: BotSpaceState, bots: ReadonlyMap<string, BotOfTab>): BotSpaceState {
  let groups: Record<string, BotPaneGroup> | null = null
  for (const group of Object.values(groupsOf(state))) {
    const info = group.bot ? bots.get(group.bot) : undefined
    if (!info) continue
    const missing = info.open.filter((tab) => !groupWith(state, tab))
    const next = withSelected(homeFirst(missing.length ? { ...group, tabOrder: [...group.tabOrder, ...missing] } : group, info.home),
      info.home, state.botMemory?.[info.bot])
    if (next !== group) (groups ??= { ...groupsOf(state) })[group.id] = next
  }
  return groups ? { ...state, groups } : state
}
