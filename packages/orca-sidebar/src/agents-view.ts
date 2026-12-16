// The sidebar's Agents body, as Orca 1.4.310's desktop window lists it (SidebarAgentsList.tsx, the list variant): one
// row per agent pane, grouped and filtered by the Agents options. Orca's own code decides the threads, their status,
// the child-agent fold, the scope filter, the groups and each row's words (lift/); this file only puts the reads where
// Orca's window keeps them and calls that code as use-agent-pane-threads.ts does, citing the Orca lines it stands for.
//
// Where the threads come from:
//  - 'window': worktree.ps's agent rows carry the desktop window's own Agents-list verdict for each pane (`activity`,
//    runtime-worktree-agent-rows.ts:168-175, published by agent-list-verdict-publisher.ts from the window's shared
//    thread build). It is how Orca's paired clients read the desktop's list. Its status, unread, recency, title and
//    child fold are the window's, so the state history the window holds (and no read serves) is already in them.
//  - 'ps': no desktop window has published (a host without one). The threads are Orca's thread build over the ps
//    rows, which carry no state history: each pane's current state only.
// Fire's page (panel.ts) and the parity check's oracle both call planAgents, so they compose the same way; the oracle
// also builds the window's own threads from status entries with history (windowThreads) for its fixture worlds.
import type { PersistedUIState } from '../lift/src/shared/orca-profiles/persisted-ui-state-types'
import type { AgentStatusEntry } from '../lift/src/shared/agent-status/contracts/agent-status-types'
import type { AgentListVerdict } from '../lift/src/shared/agent-status/presentation/agent-list-status'
import type { Repo } from '../lift/src/shared/repository/repo-types'
import type { Worktree } from '../lift/src/shared/worktree/types'
import type { TerminalTab } from '../lift/src/shared/workspace-layout/terminal-tab-types'
import type { ActivityEvent, ActivityLiveAgentSnapshot, ActivityLiveAgentState, AgentPaneThread } from '../lift/src/renderer/src/components/activity/threads/activity-thread-types'
import { buildPaneActivityEvents } from '../lift/src/renderer/src/components/activity/events/activity-pane-events'
import { capActivityEventsWithHistory } from '../lift/src/renderer/src/components/activity/events/activity-event-cap'
import { activityLiveAgentState, isRunningActivityState } from '../lift/src/renderer/src/components/activity/events/activity-event-state'
import { buildAgentPaneThreads } from '../lift/src/renderer/src/components/activity/threads/activity-thread-builder'
import { collectHiddenChildAgentPaneKeys } from '../lift/src/renderer/src/components/activity/threads/activity-thread-child-agent'
import { activityThreadRowCopy, activityThreadRowIdentity, activityThreadStatusId, statusPreviewForEntry } from '../lift/src/renderer/src/components/activity/threads/activity-thread-presentation'
import { filterThreadsByActivityScope, resolveActivityScopeRepoIds } from '../lift/src/renderer/src/components/activity/thread-list/activity-scope-filter'
import { buildActivityThreadGroups, createActivityThreadSearchMatcher, isActivitySearchQueryTooLarge } from '../lift/src/renderer/src/components/activity/thread-list/activity-thread-grouping'
import { createAgentListVerdictTracker } from '../lift/src/renderer/src/components/activity/paired-clients/agent-list-verdict-tracker'
import { getSettingsFocusedExecutionHostId } from '../lift/src/shared/execution-host/execution-host'
import { formatAgentTypeLabel } from '../lift/src/shared/agent-status/presentation/agent-type-label'
import { formatShortTimeAgo } from '../lift/src/shared/time-format/short-time-ago'
import { folderWorkspaceToWorktree } from '../lift/src/shared/folder-workspaces/folder-workspace-worktree'
import { parsePaneKey } from '../lift/src/shared/workspace-layout/stable-pane-id'
import { entryOf, type PsAgent, type PsRow } from './card-agents'
import type { OrcaReads } from './organize'
import type { AgentsPlan, AgentsRowFacts } from './panel-types'
import { isClearableActivityThread } from '../lift/src/renderer/src/components/activity/thread-list/activity-clear-completed'
import { inboxOn, planInbox, withLiveTurn } from './inbox-view'
import type { ActivityInboxRanks } from '../lift/src/renderer/src/components/activity/inbox/activity-inbox-order'

/** A ps agent row with the window's verdict (runtime-worktree-contracts.ts:78 `activity`). */
export type ActivityPsAgent = PsAgent & { activity?: AgentListVerdict }

/** The Agents options (pairing-local, each client's own: Fire's copy, from Orca's defaults) and window state. */
export type AgentsOptions = {
  groupBy: NonNullable<PersistedUIState['agentsGroupBy']>
  readFilter: NonNullable<PersistedUIState['agentsReadFilter']>
  showChildAgents: boolean
  compactMode: boolean
  showSearch: boolean
  /** The search text: window state, empty at launch (SidebarAgentsList's query). */
  query: string
  /** Folded group keys: window state, all open at launch (components/sidebar/index.tsx:131 agentsCollapsedGroupKeys). */
  collapsedGroupKeys: ReadonlySet<string>
  /** The inbox's groups as this visit committed them (activity-inbox-order.ts): window state, none at launch. */
  inboxRanks?: ActivityInboxRanks
}

export function agentsOptions(ui: Partial<PersistedUIState>, query = '', collapsed: ReadonlySet<string> = new Set()): AgentsOptions {
  // constants.ts getDefaultUIState: status, all, child agents off, compact on, search on.
  return {
    groupBy: ui.agentsGroupBy ?? 'status',
    readFilter: ui.agentsReadFilter ?? 'all',
    showChildAgents: ui.agentsShowChildAgents === true,
    compactMode: ui.agentsCompactMode !== false,
    showSearch: ui.agentsShowSearch !== false,
    query,
    collapsedGroupKeys: collapsed
  }
}

/** The workspaces a thread can belong to, by id, as the window's catalog holds them (worktrees and folder workspaces). */
function catalog(reads: Pick<OrcaReads, 'worktrees' | 'folderWorkspaces' | 'repos'>): { worktree: (id: string) => Worktree | undefined; repo: (id: string | undefined) => Repo | null; repoMap: Map<string, Repo> } {
  const byId = new Map<string, Worktree>()
  for (const worktree of reads.worktrees) byId.set(worktree.id, worktree)
  for (const folder of reads.folderWorkspaces ?? []) {
    const worktree = folderWorkspaceToWorktree(folder)
    if (!byId.has(worktree.id)) byId.set(worktree.id, worktree)
  }
  const repoMap = new Map(reads.repos.map((repo) => [repo.id, repo]))
  return { worktree: (id) => byId.get(id), repo: (id) => (id ? repoMap.get(id) ?? null : null), repoMap }
}

/** The pane's tab, as the window's tab map names it: a terminal pane's key is `${tabId}:${leafId}` (stable-pane-id.ts). */
function paneTab(paneKey: string, worktreeId: string): TerminalTab {
  const parsed = parsePaneKey(paneKey)
  return { id: parsed?.tabId ?? paneKey, worktreeId, title: '' } as unknown as TerminalTab
}

/** What the list reads of each thread beyond the thread itself: whether its turn is live and whether it is a finished
 *  worker the hidden-children view folds away. */
export type AgentThreads = {
  threads: AgentPaneThread[]
  running: ReadonlySet<string>
  foldedChildren: ReadonlySet<string>
  /** Verdict threads only: each listed pane's live turn now and its ps entry, which a verdict leaves out (the inbox's
   *  to-do and clear rules read the thread's live state; inbox-view.ts puts it back where the window keeps it). */
  live?: ReadonlyMap<string, { state: ActivityLiveAgentState | null; entry: AgentStatusEntry; clearable: boolean }>
}

/** A status entry the window holds, with what the window resolves it to: its workspace and whether its tab has a live
 *  PTY (activity-live-pane-builder.ts:92-115). */
export type WindowPane = { entry: AgentStatusEntry; worktreeId: string; hasLivePty: boolean }

/** The window's own threads (activity-thread-projection.ts over activity-event-builder.ts): each pane's events and live
 *  turn (activity-live-pane-builder.ts:116-136, activity-event-build-cache.ts resolvePaneBuild), capped
 *  (activity-event-builder.ts:229), then one thread per pane (buildAgentPaneThreads). A pane whose workspace the
 *  catalog does not hold is not listed (activity-live-pane-builder.ts:97-108: no tab context, no row worktree). */
export function windowThreads(
  panes: readonly WindowPane[],
  reads: Pick<OrcaReads, 'worktrees' | 'folderWorkspaces' | 'repos' | 'settings'>,
  acknowledgedAt: Readonly<Record<string, number>>,
  clearedAt: Readonly<Record<string, number>>,
  now: number
): AgentThreads {
  const { worktree: worktreeOf, repo: repoOf } = catalog(reads)
  const events: ActivityEvent[] = []
  const paneEntryByPaneKey: Record<string, AgentStatusEntry> = {}
  const liveAgentByPaneKey: Record<string, ActivityLiveAgentSnapshot> = {}
  for (const pane of panes) {
    const worktree = worktreeOf(pane.worktreeId)
    if (!worktree) continue
    const { entry } = pane
    const repo = repoOf(worktree.repoId)
    const tab = paneTab(entry.paneKey, worktree.id)
    const liveState = activityLiveAgentState(entry, now, pane.hasLivePty)
    const agentType = entry.agentType ?? 'unknown'
    const paneEvents = buildPaneActivityEvents({
      entry, worktree, repo, tab, agentType, agentAlive: true,
      acknowledgedAt: acknowledgedAt[entry.paneKey] ?? 0,
      clearedAt: clearedAt[entry.paneKey] ?? 0,
      liveState
    })
    if (liveState !== null) {
      liveAgentByPaneKey[entry.paneKey] = { state: liveState, timestamp: entry.stateStartedAt, worktree, repo, entry, tab, agentType }
    }
    // activity-event-collector.ts push: the pane's first row entry, its events in order.
    if (paneEntryByPaneKey[entry.paneKey] === undefined) paneEntryByPaneKey[entry.paneKey] = entry
    events.push(...paneEvents)
  }
  const capped = capActivityEventsWithHistory(events)
  const threads = buildAgentPaneThreads({
    events: capped.events,
    liveAgentByPaneKey,
    paneEntryByPaneKey,
    generatedTitlesEnabled: reads.settings?.tabAutoGenerateTitle === true // use-agent-pane-thread-store-data.ts:137
  })
  return {
    threads,
    running: new Set(threads.filter((thread) => isRunningActivityState(thread.currentAgentState)).map((thread) => thread.paneKey)),
    // use-agent-pane-threads.ts:163-168, classified over every thread.
    foldedChildren: collectHiddenChildAgentPaneKeys(threads)
  }
}

/** The verdicts the window publishes for these threads (agent-list-verdict-publisher.ts: its tracker over the window's
 *  'all' threads and status entries). The parity check's fixture worlds put them on their ps rows, as Orca's host does. */
export function windowVerdicts(
  built: AgentThreads,
  statuses: ReadonlyMap<string, AgentStatusEntry>,
  acknowledgedAt: Readonly<Record<string, number>>
): Record<string, AgentListVerdict> {
  const byKey = new Map(built.threads.map((thread) => [thread.paneKey, thread]))
  const tracker = createAgentListVerdictTracker()
  tracker.collect({ threads: built.threads, thread: (paneKey) => byKey.get(paneKey), statuses, acknowledgedAt })
  return tracker.snapshot()
}

/** The desktop window's threads as its verdicts describe them. Each verdict carries the thread's status, unread,
 *  recency and title (agent-list-verdict-tracker.ts:35-47) and its child fold (:186-199); the thread is drawn with its
 *  workspace, project, agent and status line from the pane's ps row. Its status stands as the window's: the thread's
 *  newest event is that status (activity-thread-presentation.ts:166-179 reads it back unchanged). */
export function verdictThreads(reads: Pick<OrcaReads, 'worktrees' | 'folderWorkspaces' | 'repos'>, ps: readonly PsRow[], now: number): AgentThreads | null {
  const { worktree: worktreeOf, repo: repoOf } = catalog(reads)
  const listed: { thread: AgentPaneThread; order: number }[] = []
  const running = new Set<string>()
  const foldedChildren = new Set<string>()
  const live = new Map<string, { state: ActivityLiveAgentState | null; entry: AgentStatusEntry; clearable: boolean }>()
  let published = false
  for (const row of ps) {
    for (const agent of (row.agents ?? []) as ActivityPsAgent[]) {
      const verdict = agent.activity
      if (!verdict) continue
      published = true
      if (!verdict.listed) continue
      const worktree = worktreeOf(row.worktreeId)
      if (!worktree) continue
      const entry = entryOf(agent, row.worktreeId)
      const { mainAgent: _verdictOwnsMark, ...eventEntry } = entry
      const tab = paneTab(agent.paneKey, worktree.id)
      const agentType = entry.agentType ?? 'unknown'
      const latestEvent: ActivityEvent = {
        id: `agent:${agent.paneKey}:${verdict.status}:${verdict.sortAt}`,
        state: verdict.status as ActivityEvent['state'],
        timestamp: verdict.sortAt,
        observedAt: verdict.sortAt,
        worktree, repo: repoOf(worktree.repoId), entry: eventEntry as AgentStatusEntry, tab, agentType,
        agentAlive: true,
        unread: verdict.unread
      }
      listed.push({
        order: listed.length,
        thread: {
          paneKey: agent.paneKey,
          paneTitle: verdict.title,
          worktree,
          repo: repoOf(worktree.repoId),
          tab,
          agentType,
          currentAgentState: null,
          currentAgentEntry: null,
          responsePreview: statusPreviewForEntry(entry, entry.state),
          latestTimestamp: verdict.sortAt,
          latestEvent,
          events: [latestEvent],
          unread: verdict.unread
        }
      })
      // use-agent-pane-threads.ts:176-183: a live turn keeps its row under "unread only".
      const liveState = activityLiveAgentState(entry, now, agent.hasLivePty === true)
      live.set(agent.paneKey, { state: liveState, entry, clearable: verdict.clearable })
      if (isRunningActivityState(liveState)) running.add(agent.paneKey)
      if (verdict.foldedChild) foldedChildren.add(agent.paneKey)
    }
  }
  if (!published) return null
  // activity-thread-builder.ts:205: newest first.
  listed.sort((a, b) => b.thread.latestTimestamp - a.thread.latestTimestamp || a.order - b.order)
  return { threads: listed.map((entry) => entry.thread), running, foldedChildren, live }
}

/** The ps rows as the window's status entries, without state history (the 'ps' source). */
export function psPanes(ps: readonly PsRow[]): WindowPane[] {
  return ps.flatMap((row) => (row.agents ?? []).map((agent) => ({ entry: entryOf(agent, row.worktreeId), worktreeId: row.worktreeId, hasLivePty: agent.hasLivePty === true })))
}

/** One row's facts as ActivityThreadRow draws them (activity-thread-row.tsx:97-200). */
function rowFacts(thread: AgentPaneThread, groupBy: AgentsOptions['groupBy'], now: number, clearable: boolean): AgentsRowFacts {
  const copy = activityThreadRowCopy(thread)
  const { showProject, showWorkspace } = activityThreadRowIdentity(thread, groupBy)
  return {
    key: thread.paneKey,
    title: copy.taskTitle,
    status: activityThreadStatusId(thread), // ThreadAgentStateIndicator
    unread: thread.unread,
    time: formatShortTimeAgo(thread.latestTimestamp, now), // EventTime compact: formatUiShortTimeAgo, English
    line: copy.statusLine || null,
    lineKind: copy.statusKind,
    agent: formatAgentTypeLabel(thread.agentType),
    project: showProject && thread.repo ? thread.repo.displayName : null,
    workspace: showWorkspace ? copy.workspaceLabel : null,
    clearable
  }
}

/** The Agents body for these threads and options (use-agent-pane-threads.ts:139-221, then
 *  activity-thread-virtual-items.ts for what is drawn). */
export function agentsList(
  built: AgentThreads,
  reads: Pick<OrcaReads, 'repos' | 'settings'>,
  ui: Partial<PersistedUIState>,
  options: AgentsOptions,
  now: number
): Pick<AgentsPlan, 'groups' | 'empty' | 'count' | 'markAllReadKeys' | 'clearCompletedKeys' | 'scopeFilterCount' | 'scope'> {
  const repoMap = new Map(reads.repos.map((repo) => [repo.id, repo]))
  // :139-158, scope first. The other-device filter reads paired host statuses, which no read serves: none is known.
  const { threads: scoped } = filterThreadsByActivityScope({
    threads: built.threads,
    scope: {
      visibleHostIds: ui.agentsVisibleHostIds ?? null,
      filterRepoIds: resolveActivityScopeRepoIds(ui.agentsFilterRepoIds ?? [], repoMap),
      defaultHostId: getSettingsFocusedExecutionHostId(reads.settings),
      hideWorkspacesFromOtherDevices: ui.agentsHideWorkspacesFromOtherDevices === true,
      pairedDeviceIdsByEnvironment: new Map(),
      hideAutomationGeneratedWorkspaces: ui.agentsHideAutomationGeneratedWorkspaces === true,
      hideCliCreatedWorkspaces: ui.agentsHideCliCreatedWorkspaces === true
    },
    exemptPaneKey: null // no agent pane is focused in Fire's window
  })
  // :170-205
  const normalizedQuery = isActivitySearchQueryTooLarge(options.query) ? null : options.query.trim().toLowerCase()
  const matches = normalizedQuery === null ? null : createActivityThreadSearchMatcher(normalizedQuery)
  const visible = scoped.filter((thread) => {
    if (options.readFilter === 'unread' && !thread.unread && !built.running.has(thread.paneKey)) return false
    if (!options.showChildAgents && built.foldedChildren.has(thread.paneKey)) return false
    return matches !== null && matches(thread)
  })
  // The row's clear and Clear completed read each thread's live turn (activity-clear-completed.ts:10-17).
  const clearable = new Set(visible.filter((thread) => isClearableActivityThread(withLiveTurn(thread, built))).map((thread) => thread.paneKey))
  const groups = buildActivityThreadGroups(visible, options.groupBy).map((group) => {
    // activity-thread-virtual-items.ts:17-34: a folded group keeps its header and drops its rows; no headers ungrouped.
    const folded = options.groupBy !== 'none' && options.collapsedGroupKeys.has(group.key)
    return {
      key: group.key,
      label: group.label,
      state: group.state ?? null,
      count: group.threads.length, // ActivityStatusGroupHeader: the group's thread count
      folded,
      rows: folded ? [] : group.threads.map((thread) => rowFacts(thread, options.groupBy, now, clearable.has(thread.paneKey)))
    }
  })
  // activity-thread-list-pane.tsx:389-396: "No agent activity matches these filters." when nothing is listed.
  // use-agent-pane-threads.ts:207-218: Mark all read reads every thread but the hidden children, whatever the filters.
  const markAllRead = built.threads.filter((thread) => options.showChildAgents || !built.foldedChildren.has(thread.paneKey))
  return {
    groups, empty: visible.length === 0, count: visible.length,
    markAllReadKeys: markAllRead.filter((thread) => thread.unread).map((thread) => thread.paneKey),
    // use-activity-thread-action-bindings.ts:55-61: Clear completed touches only the visible rows.
    clearCompletedKeys: visible.filter((thread) => clearable.has(thread.paneKey)).map((thread) => thread.paneKey),
    scope: {
      hideAutomation: ui.agentsHideAutomationGeneratedWorkspaces === true,
      hideCli: ui.agentsHideCliCreatedWorkspaces === true,
      hideOtherDevices: ui.agentsHideWorkspacesFromOtherDevices === true,
      filterRepoIds: [...(ui.agentsFilterRepoIds ?? [])],
      visibleHostIds: ui.agentsVisibleHostIds ? [...ui.agentsVisibleHostIds] : null
    },
    // activity-scope-filter-controls.tsx useActivityScopeFilterCount.
    scopeFilterCount: (ui.agentsVisibleHostIds != null ? 1 : 0) + (ui.agentsFilterRepoIds?.length ?? 0)
      + (ui.agentsHideWorkspacesFromOtherDevices ? 1 : 0) + (ui.agentsHideAutomationGeneratedWorkspaces ? 1 : 0)
      + (ui.agentsHideCliCreatedWorkspaces ? 1 : 0)
  }
}

/** Fire's plan of the Agents body: the window's verdicts when a desktop window published them, else Orca's thread
 *  build over the ps rows. */
export function planAgents(
  reads: Pick<OrcaReads, 'worktrees' | 'folderWorkspaces' | 'repos' | 'settings' | 'lineage' | 'bots'>,
  ui: Partial<PersistedUIState>,
  ps: readonly PsRow[],
  now: number,
  options: AgentsOptions
): AgentsPlan {
  const gaps: string[] = []
  let built = verdictThreads(reads, ps, now)
  const source: AgentsPlan['source'] = built ? 'window' : 'ps'
  if (!built) {
    gaps.push("Agents list: no desktop window published its verdicts, so threads are built from worktree.ps rows, which carry no state history (each pane's current state only)")
    built = windowThreads(psPanes(ps), reads, ui.acknowledgedAgentsByPaneKey ?? {}, {}, now)
  }
  if (ui.agentsHideWorkspacesFromOtherDevices === true) gaps.push('Agents scope "other devices": paired host statuses are window state; no workspace counts as another device\'s')
  // sidebar-activity-body.tsx: with the app rail and the activity center both on, Orca draws the inbox, not the list.
  const inbox = inboxOn(reads.settings)
    ? planInbox(built, reads, ui, { query: options.query, ranks: options.inboxRanks ?? new Map() }, source, now)
    : null
  const { inboxRanks: _ranks, ...shown } = options
  return { source, ...shown, collapsedGroupKeys: [...options.collapsedGroupKeys], ...agentsList(built, reads, ui, options, now),
    inbox: inbox?.plan ?? null, inboxRanks: inbox?.ranks ?? null, gaps }
}
