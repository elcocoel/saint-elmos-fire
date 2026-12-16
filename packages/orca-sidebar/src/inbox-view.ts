// The sidebar's Agents body as Orca 1.4.310 draws it with the app rail and the activity center on (the default for new
// profiles): the inbox (components/activity/inbox/ActivityInbox.tsx), one flat list of what is addressed to the user,
// unread above read, newest first in each. Orca's own code decides which threads it lists and as what, its order, its
// filters and what each row allows (lift/.../activity/inbox); this file feeds that code the threads Fire already builds
// (agents-view.ts) and says each row's words as AgentEntryRow does, citing the lines it stands for.
import type { Bot } from '../lift/src/shared/bot-types'
import type { ExecutionHostId } from '../lift/src/shared/execution-host/execution-host'
import type { PersistedUIState } from '../lift/src/shared/orca-profiles/persisted-ui-state-types'
import type { WorktreeLineage } from '../lift/src/shared/worktree/lineage-types'
import type { AgentPaneThread } from '../lift/src/renderer/src/components/activity/threads/activity-thread-types'
import type { ActivityInboxEntry } from '../lift/src/renderer/src/components/activity/inbox/activity-inbox-entries'
import { activityInboxKind, isActivityInboxToDo, readActivityInboxBots } from '../lift/src/renderer/src/components/activity/inbox/activity-inbox'
import { markdownPlainText } from '../lift/src/shared/markdown/markdown-plain-text'
import { filterActivityInboxEntries } from '../lift/src/renderer/src/components/activity/inbox/activity-inbox-filters'
import { orderActivityInboxEntries, type ActivityInboxRanks } from '../lift/src/renderer/src/components/activity/inbox/activity-inbox-order'
import { isActivityInboxEntryClearable, isActivityInboxEntryNews } from '../lift/src/renderer/src/components/activity/inbox/activity-inbox-entry-state'
import { setBotCatalog } from '../lift/src/renderer/src/lib/bot-catalog-snapshot'
import { activityThreadRowCopy, activityThreadStatusId, threadAgentStateLabel } from '../lift/src/renderer/src/components/activity/threads/activity-thread-presentation'
import { agentVerdictDisplayMark } from '../lift/src/shared/agent-status/lifecycle/agent-main-agent-verdict'
import { resolveWorkspaceAgent } from '../lift/src/shared/bots/workspace-agent-resolution'
import { isBotHome } from '../lift/src/shared/bots/bot-homes'
import { folderWorkspaceKey } from '../lift/src/shared/workspace/identity/workspace-scope'
import { formatAgentTypeLabel } from '../lift/src/shared/agent-status/presentation/agent-type-label'
import { formatShortTimeAgo } from '../lift/src/shared/time-format/short-time-ago'
import { botItemEventId, formatBotItemNumber, parseBotItemEventId, type BotItem } from '../lift/src/shared/bots/bot-items'
import { botItemActivityMarkKey, type BotItemActivityMark } from '../lift/src/shared/bots/bot-item-activity-marks'
import { isBotItemCleared, isBotItemUnread, readBotItemMark, type BotItemActivityMarks } from '../lift/src/renderer/src/components/activity/inbox/activity-inbox-bot-item-marks'
import { botRefKey } from '../lift/src/renderer/src/lib/bot-hosts'
import { readBotItemsCleared, readBotItemsSeen } from '../lift/src/renderer/src/lib/bot-items-seen'
import { readBotNeedsYouOthersLast } from '../lift/src/renderer/src/lib/bot-catalog-snapshot'
import { isLiveAccessRequest } from '../lift/src/renderer/src/components/activity/inbox/activity-inbox'
import type { HostAccessRequest } from '../lift/src/renderer/src/lib/bot-access-requests'
import type { ConnectorAccessRequest } from '../lift/src/shared/connector-bot-access-contract'
import { LOCAL_EXECUTION_HOST_ID } from '../lift/src/shared/execution-host/execution-host'
import type { AgentThreads } from './agents-view'
import type { BotReads } from './bots-view'
import type { OrcaReads } from './organize'
import type { InboxPlan, InboxRowFacts } from './panel-types'

export type InboxStatusFilter = NonNullable<PersistedUIState['activityInboxStatusFilter']>

/** The inbox's window state: its search text, the row opened last and the groups this visit committed. */
export type InboxWindow = { query: string; ranks: ActivityInboxRanks }

/** sidebar-activity-body.tsx with components/sidebar/index.tsx: the inbox draws when the app rail and the activity
 *  center are both on (settings; both true for a new profile, getDefaultSettings). */
export function inboxOn(settings: unknown): boolean {
  const s = settings as { experimentalAppRail?: boolean; experimentalActivityCenter?: boolean } | undefined
  return s?.experimentalAppRail === true && s.experimentalActivityCenter === true
}

/** The bot catalog the carried inbox reads (bot-catalog-snapshot.ts), from bots.list: this host's bots, live, listed,
 *  with the Needs you counts bots.list answers. */
function feedBotCatalog(bots: BotReads | undefined, botsEnabled: boolean): readonly Bot[] {
  const listed = botsEnabled ? bots?.listing?.bots ?? [] : []
  const byHost = new Map<ExecutionHostId, { state: 'live'; listed: 'read'; bots: Bot[]; needsYou?: { counts: Record<string, number>; othersLast?: Record<string, number> } }>()
  // bot-catalog-snapshot.ts:93-100: the counts and, from a host that says them, each bot's newest Needs you event
  // (needsYouOthersLast; none from an older host, whose items are then to-dos).
  const othersLast = bots?.listing?.needsYouOthersLast
  for (const bot of listed) {
    const entry = byHost.get(bot.hostId) ?? { state: 'live' as const, listed: 'read' as const, bots: [],
      ...(bots?.listing?.needsYou ? { needsYou: { counts: bots.listing.needsYou, ...(othersLast ? { othersLast } : {}) } } : {}) }
    entry.bots.push(bot)
    byHost.set(bot.hostId, entry)
  }
  setBotCatalog(byHost)
  return listed
}

/** The bot a thread's workspace belongs to (activity-inbox-bot-workspace.ts botOfWorkspace): the bot whose home it is
 *  (findBotByWorkspace, bot-workspace.ts:29-35), else the bot whose home folder the sidebar nests it beneath
 *  (use-worktree-bot.ts:57-77 botOfFolders over its folder ancestors), walked here through worktree.lineageList. */
function botOf(bots: readonly Bot[], reads: Pick<OrcaReads, 'folderWorkspaces' | 'lineage'>, worktree: { id: string; hostId?: ExecutionHostId }): Bot | null {
  if (bots.length === 0) return null
  const own = resolveWorkspaceAgent(bots, worktree.id, worktree.hostId)?.agent
  if (own) return own
  const folders = new Map<string, (typeof reads.folderWorkspaces)[number]>((reads.folderWorkspaces ?? []).map((folder) => [folderWorkspaceKey(folder.id), folder]))
  const seen = new Set<string>()
  for (let id = reads.lineage?.[worktree.id]?.parentWorktreeId; id && !seen.has(id); id = (reads.lineage as Record<string, WorktreeLineage>)[id]?.parentWorktreeId) {
    seen.add(id)
    const folder = folders.get(id)
    if (folder) for (const bot of bots) if (isBotHome(folder, bot)) return bot
  }
  return null
}

/** A verdict thread with its live turn where the window's build keeps it (currentAgentState, and for a failed main
 *  agent its entry), so the inbox's to-do and clear rules read what the window's do. The status is unchanged: a live
 *  state stands only where it is the verdict's status (activity-thread-presentation.ts:168-180 reads it back), or where
 *  a failed main agent still has live work (the verdict says not clearable, :170 keeps 'failed'). */
export function withLiveTurn(thread: AgentPaneThread, built: AgentThreads): AgentPaneThread {
  const live = built.live?.get(thread.paneKey)
  if (!live?.state) return thread
  const status = activityThreadStatusId(thread)
  if (live.state === status) return { ...thread, currentAgentState: live.state }
  if (status === 'failed' && !live.clearable && agentVerdictDisplayMark(live.entry) === 'failed') {
    return { ...thread, currentAgentState: live.state, currentAgentEntry: live.entry }
  }
  return thread
}

/** activity-inbox-agent-entries.ts agentEntryOf, over Fire's bot catalog: every ask and finished turn, read or not;
 *  a bot's own finished turn is hidden (and still read by Mark all read while unread). */
function agentEntries(threads: readonly AgentPaneThread[], bots: readonly Bot[], reads: Pick<OrcaReads, 'folderWorkspaces' | 'lineage'>) {
  const entries: Extract<ActivityInboxEntry, { kind: 'agent' }>[] = []
  const hiddenUnread: AgentPaneThread[] = []
  for (const thread of threads) {
    const kind = activityInboxKind(thread)
    if (kind === null) continue
    const bot = botOf(bots, reads, thread.worktree)
    if (kind === 'outcome' && activityThreadStatusId(thread) !== 'failed' && bot !== null) {
      if (thread.unread) hiddenUnread.push(thread)
      continue
    }
    const todo = isActivityInboxToDo(thread)
    entries.push({
      kind: 'agent', key: `agent:${thread.paneKey}`, at: thread.latestTimestamp, thread, ask: kind === 'ask',
      read: !thread.unread, ...(todo ? { todo: true as const } : {}), bot
    })
  }
  return { entries, hiddenUnread }
}

/** One bot's items list as bots.items.owner.list answers it ({ botId, summary: true }, use-bot-items.ts:51-57). */
export type BotItemsRead = { items: BotItem[]; seenEventId: string }

/** The activity marks this window holds (activity-inbox-bot-item-reads.ts reads the store's botItemActivityMarks): the
 *  pairing-local marks (ui.botItemActivityMarks), each bot whose host keeps marks (bot.itemActivityMarks) adopted as
 *  bot-item-mark-host-sync.ts:198-262 adopts them once settled: the host's marks stand, and a local mark the host lacks
 *  goes once this device has seeded that bot (activityMarkSeeds), else stays (a seed this window would send). */
function itemMarks(bots: readonly Bot[], ui: Partial<PersistedUIState>): BotItemActivityMarks {
  const marks: Record<string, BotItemActivityMark> = { ...(ui.botItemActivityMarks ?? {}) }
  const seeds = new Set(ui.activityMarkSeeds ?? [])
  for (const bot of bots) {
    const hostMarks = bot.itemActivityMarks
    if (hostMarks === undefined) continue
    const prefix = botItemActivityMarkKey(bot.hostId, bot.id, '')
    const seeded = seeds.has(`bot:${prefix.slice(0, -1)}`) // activity-mark-seeds.ts:8 activityMarkSeedKey('bot', botKey)
    for (const key of Object.keys(marks)) {
      if (key.startsWith(prefix) && !Object.hasOwn(hostMarks, key.slice(prefix.length)) && seeded) delete marks[key]
    }
    for (const [uid, mark] of Object.entries(hostMarks)) marks[prefix + uid] = mark
  }
  return marks
}

/** The seen mark a fresh visit's landed read opens with (use-bot-items-seen-mark.ts:27-37 and
 *  ActivityInboxBotRows.tsx:107-114): the later of the read's mark and the bot's own; null for a host too old to say
 *  what is new (no needsYouOthersLast), where every item is a to-do. */
function itemsSeen(bot: Bot, read: BotItemsRead): number | null {
  if (readBotNeedsYouOthersLast(bot) === null) return null
  const known = readBotItemsSeen(bot)
  const atRead = parseBotItemEventId(read.seenEventId) ?? 0
  const later = known > 0 && known > atRead ? botItemEventId(known) : read.seenEventId
  return parseBotItemEventId(later ?? '') ?? 0
}

/** buildBotItemEntries (activity-inbox-bot-item-reads.ts:128-163) at the start of a visit (nothing opened), over each
 *  counted bot's Needs you items (botItemsInNeedsYou, :75-96: status needs_you, not snoozed now). */
function itemEntries(counted: readonly Bot[], reads: Record<string, BotItemsRead | null> | null | undefined, ui: Partial<PersistedUIState>,
  now: number, gaps: string[]) {
  const entries: Extract<ActivityInboxEntry, { kind: 'item' }>[] = []
  const marks = itemMarks(counted, ui)
  for (const bot of counted) {
    const read = reads?.[bot.id]
    if (!read) {
      gaps.push(`Inbox bot items: ${bot.name}'s items (bots.items.owner.list) not read: none listed`)
      continue
    }
    const seen = itemsSeen(bot, read)
    const todo = seen === null
    const botCleared = readBotItemsCleared(bot)
    for (const item of read.items) {
      if (item.status !== 'needs_you' || (item.snoozedUntil !== null && item.snoozedUntil > now)) continue
      const mark = readBotItemMark(marks, bot, item)
      if (!todo && isBotItemCleared(mark, item, botCleared)) continue
      entries.push({
        kind: 'item', key: `item:${botRefKey(bot)}:${item.uid}`, at: item.lastActivityAt, bot, item,
        read: !isBotItemUnread(item, seen, mark), ...(todo ? { todo: true as const } : {})
      })
    }
  }
  return entries
}

/** The access requests this host lists (bot-access-requests.ts:118-140, bots.access.list as this host's account; a
 *  signed-out host lists none), live ones only (use-live-access-requests.ts, activity-inbox.ts isLiveAccessRequest), as
 *  ActivityInbox.tsx:152-162 lists them: a to-do, its bot's row when the bot is listed. */
function accessEntries(requests: readonly ConnectorAccessRequest[] | null | undefined, bots: readonly Bot[], botsEnabled: boolean,
  now: number, gaps: string[]) {
  if (!botsEnabled) return []
  if (requests == null) {
    gaps.push('Inbox access requests: bots.access.list not read: none listed')
    return []
  }
  return requests.map((request): HostAccessRequest => ({ ...request, hostId: LOCAL_EXECUTION_HOST_ID }))
    .filter((request) => isLiveAccessRequest(request, now))
    .map((request): Extract<ActivityInboxEntry, { kind: 'access' }> => ({
      kind: 'access', key: `access:${request.hostId}:${request.requestId}`, at: request.createdAt, request,
      bot: bots.find((bot) => bot.id === request.botId && bot.hostId === request.hostId) ?? null
    }))
}

/** A bot item's row as ItemEntryRow draws it (activity-inbox-entries.tsx:238-322), at the start of a visit (none gone). */
function itemRowFacts(entry: Extract<ActivityInboxEntry, { kind: 'item' }>, now: number): InboxRowFacts {
  const { bot, item } = entry
  const ask = item.question?.gist ?? item.waitingAsk
  return {
    kind: 'item',
    key: entry.key,
    paneKey: null,
    botId: bot.id,
    title: bot.name,
    avatar: { bot: bot.name },
    time: formatShortTimeAgo(item.lastActivityAt, now),
    at: item.lastActivityAt,
    line: item.title,
    status: null,
    context: `${formatBotItemNumber(item.number)} · ${ask || 'Needs you'}`, // :266, the ask as it is
    todo: entry.todo === true,
    read: entry.read,
    news: isActivityInboxEntryNews(entry),
    clearable: isActivityInboxEntryClearable(entry)
  }
}

/** An access request's row as AccessEntryRow draws it (activity-inbox-entries.tsx:324-372): always a to-do, drawn
 *  unread; its time left counted as RowTimeLeft does (ActivityInboxRow.tsx:295-306, never under a minute). */
function accessRowFacts(entry: Extract<ActivityInboxEntry, { kind: 'access' }>, now: number): InboxRowFacts {
  const { request, bot } = entry
  const requester = request.requester.name || request.requester.handle
  const source = request.source === 'slack' ? 'Slack' : 'Linear'
  return {
    kind: 'access',
    key: entry.key,
    paneKey: null,
    botId: bot?.id ?? null,
    title: bot?.name ?? requester,
    avatar: bot ? { bot: bot.name } : { agent: requester },
    time: formatShortTimeAgo(request.createdAt, now),
    at: request.createdAt,
    line: `${requester} asked for access`,
    status: null,
    context: `Access request · ${source} · Expires in ${formatShortTimeAgo(now, Math.max(request.expiresAt, now + 60_000))}`,
    todo: true,
    read: false,
    news: isActivityInboxEntryNews(entry),
    clearable: isActivityInboxEntryClearable(entry)
  }
}

/** One row as AgentEntryRow draws it (activity-inbox-entries.tsx:188-236). */
function rowFacts(entry: Extract<ActivityInboxEntry, { kind: 'agent' }>, now: number): InboxRowFacts {
  const { thread, bot } = entry
  const { taskTitle, statusLine, statusKind, workspaceLabel } = activityThreadRowCopy(thread)
  return {
    kind: 'agent',
    key: entry.key,
    paneKey: thread.paneKey,
    botId: bot?.id ?? null,
    title: bot ? bot.name : taskTitle,
    avatar: bot ? { bot: bot.name } : { agent: formatAgentTypeLabel(thread.agentType) },
    time: formatShortTimeAgo(thread.latestTimestamp, now),
    at: thread.latestTimestamp,
    // :208, a message's Markdown made one plain line, a tool or state line as it is; an empty line draws nothing
    line: !statusLine ? null : statusKind === 'message' ? markdownPlainText(statusLine) : statusLine,
    status: activityThreadStatusId(thread),
    context: `${threadAgentStateLabel(thread)} · ${bot ? taskTitle : workspaceLabel}`,
    todo: entry.todo === true && !entry.gone, // the "To do" badge
    read: entry.read,
    news: isActivityInboxEntryNews(entry),
    clearable: isActivityInboxEntryClearable(entry)
  }
}

/** The inbox for these threads (ActivityInbox.tsx:105-445): entries, the visit's order, the filters, the empty line,
 *  and what Mark all read reads. `ui` holds the pairing-local fields (Unreads is agentsReadFilter, the status filter
 *  activityInboxStatusFilter). Returns the ranks to commit, as the window commits them after a render. */
export function planInbox(
  built: AgentThreads,
  reads: Pick<OrcaReads, 'folderWorkspaces' | 'lineage' | 'bots' | 'settings'>,
  ui: Partial<PersistedUIState>,
  window: InboxWindow,
  source: InboxPlan['source'],
  now: number
): { plan: InboxPlan; ranks: ActivityInboxRanks } {
  const gaps: string[] = []
  const botsEnabled = (reads.settings as { botsEnabled?: boolean } | undefined)?.botsEnabled !== false
  const bots = feedBotCatalog(reads.bots, botsEnabled)
  const threads = built.threads.map((thread) => withLiveTurn(thread, built))
  const { entries, hiddenUnread } = agentEntries(threads, bots, reads)
  // ActivityInbox.tsx:136-162: item rows only for the bots the dot counts (live, unpaused, with items needing you), then
  // the access requests.
  const counted = readActivityInboxBots(botsEnabled).map(({ bot }) => bot)
  const items = itemEntries(counted, reads.bots?.items, ui, now, gaps)
  const access = accessEntries(reads.bots?.accessRequests, bots, botsEnabled, now, gaps)
  const all: ActivityInboxEntry[] = [...entries, ...items, ...access]
  if (source === 'ps') gaps.push("Inbox: no desktop window published its verdicts; threads are built from worktree.ps rows without state history")
  const { ordered, ranks } = orderActivityInboxEntries(window.ranks, all)
  const readFilter = ui.agentsReadFilter ?? 'all'
  const statusFilter: InboxStatusFilter = ui.activityInboxStatusFilter ?? 'all'
  const unreadsOnly = readFilter === 'unread'
  const shown = filterActivityInboxEntries(ordered, { unreadsOnly, keptWhileUnreadsOnly: new Set(), statusFilter, searchQuery: window.query })
  const hasRows = all.length > 0
  const filtersApplied = statusFilter !== 'all' || window.query.trim().length > 0
  // :262-268, use-activity-thread-action-bindings.ts:51-54: to-dos are left alone by Mark all read.
  const markAllRead = [...entries.filter((entry) => !entry.todo).map((entry) => entry.thread), ...hiddenUnread]
  const rows = shown.map((entry) => entry.kind === 'agent' ? rowFacts(entry, now)
    : entry.kind === 'item' ? itemRowFacts(entry, now) : accessRowFacts(entry, now))
  // :269-277: Mark all read is on while an agent turn or a bot item (not a to-do) is unread.
  const unreadItems = items.some((entry) => !entry.todo && !entry.read)
  return {
    ranks,
    plan: {
      source,
      readFilter,
      statusFilter,
      query: window.query,
      // :391 the toolbar shows with rows, or while a status filter is set.
      toolbar: hasRows || statusFilter !== 'all',
      rows,
      // ActivityInboxHeaderCount: the shown rows less those kept only because they were opened.
      count: rows.length,
      empty: rows.length > 0 ? null : hasRows && filtersApplied ? 'no-match' : unreadsOnly && hasRows ? 'show-read' : 'caught-up',
      hasUnread: markAllRead.some((thread) => thread.unread) || unreadItems,
      markAllReadKeys: markAllRead.filter((thread) => thread.unread).map((thread) => thread.paneKey),
      gaps
    }
  }
}
