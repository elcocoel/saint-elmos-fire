// Orca's Bots section as plain data: which bots and groups it lists, in what order, folded or open, and the chats
// listed under each bot. Orca's own code decides all of it (lift/src/shared/bots); this file puts the shipped reads
// (bots.list, bots.groups.list, bots.chatTree, folderWorkspace.list, ui, settings, worktree.ps) where Orca's window
// keeps them and calls that code as Orca 1.4.310's components do, citing the lines it stands for. What no shipped
// read carries is named in `gaps`, never guessed.
import type { Bot } from '../lift/src/shared/bot-types'
import type { BotGroup } from '../lift/src/shared/bots/bot-group'
import type { FolderWorkspace } from '../lift/src/shared/folder-workspaces/folder-workspace-types'
import type { PersistedUIState } from '../lift/src/shared/orca-profiles/persisted-ui-state-types'
import type { WorktreeStatus } from '../lift/src/shared/worktree/row-display/worktree-status-rollup'
import { getBotSidebarEntries, type BotSidebarEntry } from '../lift/src/shared/bots/bot-sidebar-entries'
import { arrangeBotSidebarEntries, normalizeBotSidebarView, withoutSharedBots } from '../lift/src/shared/bots/bot-sidebar-view'
import { filterBotSidebarEntriesByHost } from '../lift/src/shared/bots/bot-sidebar-host-filter'
import { botPreviewFacts, botPreviewSignal, type BotPreviewSignal } from '../lift/src/shared/bots/bot-collapsed-preview'
import { botChatFoldKey, botOwnChatTree, orderBotChats, type BotChatTreeRead } from '../lift/src/shared/bots/bot-chat-tree'
import { botListsUnderRow, buildBotSidebarTree } from '../lift/src/shared/bots/bot-sidebar-tree'
import { botSidebarChatFoldTimes, splitOlderBotSidebarChats } from '../lift/src/shared/bots/bot-sidebar-older-chats'
import { BOTS_GROUP_KEY, getLineageGroupKey, PROJECTS_SECTION_GROUP_KEY } from '../lift/src/shared/sidebar-list/sections/group-keys'
import { folderWorkspaceKey } from '../lift/src/shared/workspace/identity/workspace-scope'
import { getWorktreeHostIdentity } from '../lift/src/shared/worktree/host-qualified-identity'
import type { BotChatPlan, BotEntryPlan, BotsPlan } from './panel-types'
import type { BotItemsRead } from './inbox-view'
import type { ConnectorAccessRequest } from '../lift/src/shared/connector-bot-access-contract'

/** The bot reads: bots.list's answer, bots.groups.list's groups and each bot's bots.chatTree, by bot id. */
export type BotReads = {
  listing?: {
    bots?: Bot[]
    needsYou?: Record<string, number>
    /** Each bot's newest Needs you event by someone else (bots-list-facts.ts:34-39); absent from an older host. */
    needsYouOthersLast?: Record<string, number>
    pairedServerAskBotIds?: string[]
  } | null
  groups?: BotGroup[] | null
  chatTrees?: Record<string, BotChatTreeRead | null> | null
  /** The inbox's reads: each counted bot's bots.items.owner.list ({ botId, summary: true }), by bot id. */
  items?: Record<string, BotItemsRead | null> | null
  /** bots.access.list's waiting requests on this host; null when not read (a signed-out host lists none). */
  accessRequests?: ConnectorAccessRequest[] | null
}

/** The ps fields the Bots section reads: each workspace's sidebar dot (runtime-worktree-contracts.ts:145). */
export type BotPsRow = { worktreeId: string; sidebarStatus?: WorktreeStatus }

type Entry = BotSidebarEntry<Bot, BotGroup, FolderWorkspace>

export function planBots(input: {
  bots: BotReads
  folderWorkspaces: readonly FolderWorkspace[]
  ui: Partial<PersistedUIState>
  settings: { botsEnabled?: boolean } | null | undefined
  ps?: readonly BotPsRow[]
  now: number
}): BotsPlan {
  const { ui } = input
  const gaps: string[] = []
  const collapsed = new Set(ui.collapsedGroups ?? [])
  const shown = input.settings?.botsEnabled !== false
  const bots = (input.bots.listing?.bots ?? []).filter((bot) => bot && typeof bot.id === 'string')
  const groups = input.bots.groups ?? []
  if (input.bots.groups == null) gaps.push('bot groups (bots.groups.list) not read: none listed')
  // useBotHomeWorkspaces (bot-catalog.ts:90-115): the owners' homes among the folder workspaces.
  // bot-sidebar-entry-keys.ts:19-35: ids keyed by host; no shared agents here (sharedBotHostOf: none).
  const saved: Entry[] = getBotSidebarEntries(bots, groups, input.folderWorkspaces).map((entry) => ({
    ...entry,
    id: `${(entry.kind === 'bot' ? entry.bot : entry.group).hostId}/${(entry.kind === 'bot' ? entry.bot : entry.group).id}`
  }))
  // use-bot-sidebar-arrangement.ts:67-127 and BotCollapsedPreview.tsx:48-94: each home's status, from ps's sidebar dot.
  const statusById = new Map((input.ps ?? []).map((row) => [row.worktreeId, row.sidebarStatus ?? 'inactive']))
  const needsYou = input.bots.listing?.needsYou ?? {}
  const asks = new Set(input.bots.listing?.pairedServerAskBotIds ?? [])
  gaps.push("bot worker workspaces (a home's lineage children and stamped rows) not rebuilt: none listed or counted")
  const signalOf = (entry: Entry): BotPreviewSignal => {
    const facts = botPreviewFacts({
      own: statusById.get(folderWorkspaceKey(entry.home.id)) ?? 'inactive',
      workspaces: [],
      homeUnread: entry.home.isUnread === true,
      paused: entry.kind === 'bot' ? entry.bot.paused === true : false
    })
    if (entry.kind === 'group') return botPreviewSignal(facts)
    // BotCollapsedPreview.tsx:54-69: a live, unpaused bot with Needs you items is 'a', a paired server's ask 'p'.
    const mark = entry.bot.paused ? '-' : (needsYou[entry.bot.id] ?? 0) > 0 ? 'a' : asks.has(entry.bot.id) ? 'p' : '-'
    return mark === 'p' ? 'attention' : botPreviewSignal({ ...facts, attention: facts.attention || mark === 'a' })
  }
  const view = normalizeBotSidebarView(ui.botSidebarView)
  // SidebarBotsSection.tsx:153-176: asleep is no signal and not the open workspace (a fresh window has none open).
  const arranged = arrangeBotSidebarEntries(
    withoutSharedBots(filterBotSidebarEntriesByHost(saved, ui.botsVisibleHostIds ?? null), view, () => false),
    view,
    (entry) => {
      const signal = signalOf(entry)
      return {
        asleep: signal === null,
        signal,
        // selectWorkspaceLastActivityAt with no window stamps: the home's own lastActivityAt.
        activityAt: Math.max(entry.home.lastActivityAt ?? 0, entry.kind === 'group' ? (entry.group.latest?.at ?? 0) : 0)
      }
    }
  )
  if (view.sortBy === 'smart' && arranged.some((entry) => entry.kind === 'group'))
    gaps.push("a group's room status (agentStatusByPaneKey) is window state: groups rank by their home alone")

  const folds = ui.botChatFolds ?? {}
  const entries = arranged.map((entry): BotEntryPlan => {
    const homeId = entry.home.id
    if (entry.kind === 'group') return { kind: 'group', key: entry.id, id: entry.group.id, name: entry.group.name, homeId }
    const bot = entry.bot
    const foldKey = getLineageGroupKey(folderWorkspaceKey(homeId)) // BotSidebarEntry.tsx:95
    const folded = collapsed.has(foldKey)
    const base = { kind: 'bot' as const, key: entry.id, id: bot.id, name: bot.name, homeId, folded, foldKey, paused: bot.paused === true }
    // BotSidebarEntry.tsx:154: folded, the bot reads nothing from its host.
    if (!botListsUnderRow({ folded, hostDown: false })) return { ...base, chats: [], older: [] }
    const read = input.bots.chatTrees?.[bot.id]
    if (!read) return { ...base, chats: null, older: [] }
    // use-bot-chat-tree.ts:236 and :300-306: the read's chats in the panel's order, group rooms folded into Home.
    const own = botOwnChatTree({ chats: orderBotChats(read.chats ?? []), workspaceChats: read.workspaceChats ?? {} })
    const tree = buildBotSidebarTree({
      chats: own.chats,
      workspaces: [] as { id: string }[],
      workspaceChats: own.workspaceChats,
      foldOf: (chatId) => folds[botChatFoldKey(bot.hostId, bot.id, chatId)],
      stepsOf: () => 0,
      activeLineId: null
    })
    // use-bot-sidebar-older-chats.ts:100-240 at a settled fresh window: a read landed, nothing held, no tab in front.
    const times = botSidebarChatFoldTimes(tree.chats.map((view) => view.chat), {
      focusedAt: new Map(),
      heldSessionIds: new Set(),
      heldLineIds: new Set(),
      readChats: own.chats,
      workspaces: [] as { id: string; hostId?: string }[],
      workspaceChats: own.workspaceChats,
      childrenOf: () => [],
      identityOf: (line) => getWorktreeHostIdentity(line as never)
    })
    const due = [...times.values()].filter(Number.isFinite).sort((a, b) => a - b)
    const passed = due.filter((at) => at <= input.now)
    const now = passed.length === 0 ? Number.NEGATIVE_INFINITY : passed[passed.length - 1]!
    const split = splitOlderBotSidebarChats(tree.chats, times, now, null)
    const chat = (view: (typeof tree.chats)[number]): BotChatPlan => ({
      chatId: view.chat.chatId,
      // BotSidebarChats.tsx:265-267
      title: view.chat.origin === 'home' ? 'Home Chat' : view.chat.title,
      origin: view.chat.origin,
      foldable: view.foldable,
      open: view.open
    })
    return { ...base, chats: split.recent.map(chat), older: split.older.map(chat) }
  })
  if (entries.some((entry) => entry.kind === 'bot' && entry.chats === null))
    gaps.push('a bot whose bots.chatTree is not read lists nothing under its row, as Orca does while its read loads')
  gaps.push("tab focus times (the window's tab lastFocusedAt) are not in session.tabs.listAll: a chat focused in the last day may fold")
  return {
    shown,
    position: ui.sidebarProjectsFirst === true ? 'below' : 'above',
    folded: collapsed.has(BOTS_GROUP_KEY),
    projectsFolded: shown && collapsed.has(PROJECTS_SECTION_GROUP_KEY),
    entries,
    empty: entries.length > 0 ? 'none' : saved.length > 0 ? 'no-match' : 'first-bot',
    gaps
  }
}
