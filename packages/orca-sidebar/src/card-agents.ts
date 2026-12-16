// A workspace card's agents, as Orca's card draws them (WorktreeCardAgents.tsx), from the shipped reads worktree.ps and
// session.tabs.listAll. Orca's own code decides the order, the lineage tree, the title, the dot and whether the card
// lists its agents at all (lift/); this file only builds the status entries that code reads, from the ps rows, the way
// Orca's status store holds them, and cites the Orca 1.4.310 lines it stands for. Fire's page (panel.ts, through the
// generated organizer) and the parity check's oracle (sidebar-view.ts) both call it, so they compose the same way.
import type { PersistedUIState } from '../lift/src/shared/orca-profiles/persisted-ui-state-types'
import type { AgentStatusEntry } from '../lift/src/shared/agent-status/contracts/agent-status-types'
import type { DashboardAgentRow } from '../lift/src/renderer/src/components/dashboard/rows/dashboard-agent-row'
import { isFreshNonDoneAgentStatus } from '../lift/src/shared/agent-status/contracts/agent-status-freshness'
import { resolveAgentRowState } from '../lift/src/shared/agent-status/presentation/agent-row-decay-state'
import { agentEntrySessionStartedAt, resolveAgentSessionStartedAt } from '../lift/src/shared/agent-session/lifecycle/resume/agent-session-start-time'
import { getAgentRowPrimaryText } from '../lift/src/shared/agent-status/presentation/agent-row-primary-text'
import { agentRowDisplayDotState } from '../lift/src/shared/agent-row-dot-state'
import { buildAgentRowLineageTree } from '../lift/src/renderer/src/components/dashboard/rows/agent-row-lineage-model'
import { compareWorktreeAgentRows } from '../lift/src/renderer/src/components/sidebar/workspace-card/activity/worktree-agent-row-order'
import { normalizeWorktreeCardProperties } from '../lift/src/shared/worktree/row-display/card-properties'
import type { OrcaReads, WindowFacts } from './organize'
import type { AgentRowFacts, CardAgentsMode } from './panel-types'
import { lastEnteredDoneAt } from '../lift/src/renderer/src/components/dashboard/rows/agent-finished-timestamp'
import { formatCompactDuration } from '../lift/src/shared/agent-status/presentation/agent-row-decay-state'
import { agentStatusEvidenceObservedAt } from '../lift/src/shared/agent-status/contracts/agent-status-freshness'
import { agentRowToolInput, showsAgentToolPreview } from '../lift/src/shared/agent-status/presentation/agent-row-tool-preview'
import { agentToolDisplayName } from '../lift/src/shared/agent-status/presentation/agent-tool-preview'
import { agentStopDisplayStatus } from '../lift/src/shared/agent-status/lifecycle/agent-stop-display-status'
import { agentMainAgentVerdict, agentVerdictDisplayMark } from '../lift/src/shared/agent-status/lifecycle/agent-main-agent-verdict'
import { resolveRowProgramStatus } from '../lift/src/renderer/src/lib/program-status/agent-row-presentation'
import { programStatusAttentionLine } from '../lift/src/shared/program-status/presentation'
import { compactAgentStatusLine } from '../lift/src/shared/agent-status/presentation/agent-compact-status'
import { formatShortTimeAgo } from '../lift/src/shared/time-format/short-time-ago'
import { formatAgentTypeLabel } from '../lift/src/shared/agent-status/presentation/agent-type-label'
import { chatPaneKey, chatPaneKeySessionId } from '../lift/src/shared/agent-session/view/chat-pane-address'
import { agentSessionStatusSleptAt, type AgentSessionSleepFields } from '../lift/src/shared/agent-session/view/agent-session-status-slept-at'

/** One ps agent row as Orca serves it (shared/worktree/catalog/runtime-worktree-contracts.ts:38-79). */
export type PsAgent = {
  paneKey: string
  address?: string
  parentPaneKey: string | null
  state: AgentStatusEntry['state']
  workingMode?: AgentStatusEntry['workingMode']
  agentType: AgentStatusEntry['agentType'] | null
  prompt: string
  taskTitle: string | null
  displayName: string | null
  conversationName?: string
  lastAssistantMessage: string | null
  toolName: string | null
  toolInput: string | null
  interrupted: boolean
  mainAgent?: AgentStatusEntry['mainAgent']
  stateStartedAt: number
  updatedAt: number
  structuredHostOwned?: true
  hasLivePty?: true
  subagentObservation?: 'live' | 'unverifiable'
}
export type PsRow = { worktreeId: string; agents?: PsAgent[]; liveTerminalCount?: number; hasAttachedPty?: boolean; /** The desktop sidebar dot (runtime-worktree-contracts.ts:145). */ sidebarStatus?: string }
export type TabSnapshot = {
  worktree: string
  /** A terminal tab carries its pane (parentTabId, leafId) and its agent's status (agentStatus), when it has one. */
  tabs?: { id: string; type: string; sessionId?: string; parentTabId?: string; leafId?: string; agentStatus?: (HostAgentStatus & { paneKey?: string }) | null }[]
}

/** Each terminal agent's status by its pane key, from the tab snapshots, as the engine serves it to the page
 *  (orca_chat.py organizer_reads, window.agentStatus): the pane key the status names, else <tab>:<leaf>. */
export function tabAgentStatus(tabs: TabSnapshot[]): Record<string, HostAgentStatus> {
  const out: Record<string, HostAgentStatus> = {}
  for (const snapshot of tabs) {
    for (const tab of snapshot.tabs ?? []) {
      const status = tab.type === 'terminal' ? tab.agentStatus : null
      if (!status) continue
      const pane = status.paneKey || (tab.parentTabId && tab.leafId ? `${tab.parentTabId}:${tab.leafId}` : null)
      if (pane) out[pane] = status
    }
  }
  return out
}

/** The window reads a card's agents and the sleeping filter need: worktree.ps, session.tabs.listAll and the clock. */
export type WindowReads = {
  ps: { worktrees: PsRow[] }
  tabs: TabSnapshot[]
  /** The clock the reads are drawn at (ms): Orca's row states decay against it (useNow). */
  now: number
  /** Structured-chat sleep marks by pane key (the window's status bridge), when given whole (fixture worlds). */
  sleptAtByPaneKey?: Record<string, number | null>
  /** Each chat's Sleep fields from agentSession.subscribeStatus's census, by session id (orca_live LiveState.status);
   *  absent until the census has come. The window's marks are made from them (see sleepMarks). */
  statusSleep?: Record<string, AgentSessionSleepFields>
  /** Each chat's model by session id: the last AgentSessionStatusSummary.model agentSession.subscribeStatus reported
   *  (orca_live LiveState.models), which Orca's status projection copies to the row's entry.model
   *  (structured-agent-session-status-projection.ts:153). Terminal agents' models reach only Orca's own window. */
  models?: Record<string, string>
  /** Each terminal agent's status as session.tabs.listAll carries it (RuntimeMobileSessionTerminalTab.agentStatus), by
   *  its pane key: the fields that date its session. With Orca's window open it is the window's own entry, with the
   *  first start the window accepted (runtime-mobile-session-projection.ts:104-107); without, the host's. */
  agentStatus?: Record<string, HostAgentStatus>
  /** Each agent's session as this page accepted it last (rememberSessionStarts): Orca's `previous`. */
  sessionStarts?: Record<string, RememberedSession>
}

/** The fields of a terminal tab's agentStatus that date its session (agent-session-start-time.ts). */
export type HostAgentStatus = Partial<Pick<AgentStatusEntry, 'agentType' | 'providerSession' | 'connectionId' |
  'worktreeId' | 'firstStateStartedAt' | 'stateStartedAt' | 'evidenceObservedAt' | 'updatedAt'>> & {
  stateHistory?: { startedAt: number }[]
}

/** A pane's session as accepted: its identity and its first start, and when the page last saw it. */
export type RememberedSession = Pick<AgentStatusEntry, 'agentType' | 'providerSession' | 'connectionId' | 'worktreeId'> & {
  firstStateStartedAt: number
  seenAt: number
}

/** An Orca status entry from a ps agent row: the fields the card's row code reads, as the row carries them. */
export function entryOf(agent: PsAgent, worktreeId: string): AgentStatusEntry {
  const orchestration =
    agent.parentPaneKey || agent.taskTitle || agent.displayName
      ? {
          taskId: '',
          dispatchId: '',
          ...(agent.parentPaneKey ? { parentPaneKey: agent.parentPaneKey } : {}),
          ...(agent.taskTitle ? { taskTitle: agent.taskTitle } : {}),
          ...(agent.displayName ? { displayName: agent.displayName } : {})
        }
      : undefined
  return {
    paneKey: agent.paneKey,
    state: agent.state,
    ...(agent.workingMode ? { workingMode: agent.workingMode } : {}),
    prompt: agent.prompt ?? '',
    updatedAt: agent.updatedAt,
    stateStartedAt: agent.stateStartedAt,
    ...(agent.agentType ? { agentType: agent.agentType } : {}),
    worktreeId,
    stateHistory: [],
    ...(agent.toolName ? { toolName: agent.toolName } : {}),
    ...(agent.toolInput ? { toolInput: agent.toolInput } : {}),
    ...(agent.lastAssistantMessage ? { lastAssistantMessage: agent.lastAssistantMessage } : {}),
    interrupted: agent.interrupted,
    ...(agent.mainAgent ? { mainAgent: agent.mainAgent } : {}),
    ...(agent.structuredHostOwned ? { structuredHostOwned: true } : {}),
    ...(agent.subagentObservation ? { subagentObservation: agent.subagentObservation } : {}),
    ...(orchestration ? { orchestration } : {})
  } as AgentStatusEntry
}

/** What dates an agent's session: its terminal tab's status and the session this page accepted before. */
export type SessionReads = Pick<WindowReads, 'agentStatus' | 'sessionStarts'>

/** An agent's status entry dated as Orca's paired client dates it (agent-status-patch.ts:100-181, the same client
 *  Fire reads Orca as): the ps row's entry with its terminal tab's session fields (remapHostAgentStatus), and its
 *  session start resolved against the one accepted before (agent-conversation-acceptance.ts:50-70
 *  conversationSessionStartedAt, resolveAgentSessionStartedAt): kept while the agent, its provider session, its
 *  workspace and its connection stay the same, dated afresh when one changes. A chat's row has no terminal tab, so its
 *  first ps state start is accepted, as Orca's window accepts a chat's first status. Orca's reset of a conversation
 *  the pane's prompts alone tell apart (agent-pane-conversation.ts:177) needs the window's conversation records, which
 *  no read serves; a new provider session dates it afresh all the same. */
export function datedEntry(agent: PsAgent, worktreeId: string, starts?: SessionReads): AgentStatusEntry {
  const entry = entryOf(agent, worktreeId)
  const host = starts?.agentStatus?.[agent.paneKey]
  if (host) {
    if (!agent.agentType && host.agentType) entry.agentType = host.agentType
    if (host.providerSession) entry.providerSession = host.providerSession
    if (host.connectionId !== undefined) entry.connectionId = host.connectionId
    if (host.stateHistory?.length) entry.stateHistory = host.stateHistory as AgentStatusEntry['stateHistory']
    if (typeof host.firstStateStartedAt === 'number') entry.firstStateStartedAt = host.firstStateStartedAt
  }
  entry.firstStateStartedAt = resolveAgentSessionStartedAt({ entry, previous: starts?.sessionStarts?.[agent.paneKey] })
  return entry
}

/** A session unseen this long is forgotten: Orca drops a pane's records when the pane is retired, a fact no read
 *  carries, so a page keeps an absent pane's session a while (a pane missing from one read keeps its place). */
const FORGET_SESSION_AFTER_MS = 24 * 60 * 60 * 1000

/** The sessions this page accepts from these reads, to date the next ones by (Orca's agentStatusByPaneKey and
 *  agentConversationsByPaneKey, which keep a pane's first start). The same object back when nothing changed. */
export function rememberSessionStarts(window: WindowReads): Record<string, RememberedSession> {
  const previous = window.sessionStarts ?? {}
  const next: Record<string, RememberedSession> = {}
  for (const [paneKey, session] of Object.entries(previous)) {
    if (window.now - session.seenAt < FORGET_SESSION_AFTER_MS) next[paneKey] = session
  }
  for (const row of window.ps.worktrees) {
    for (const agent of row.agents ?? []) {
      const entry = datedEntry(agent, row.worktreeId, window)
      next[agent.paneKey] = {
        ...(entry.agentType ? { agentType: entry.agentType } : {}),
        ...(entry.providerSession ? { providerSession: entry.providerSession } : {}),
        ...(entry.connectionId !== undefined ? { connectionId: entry.connectionId } : {}),
        ...(entry.worktreeId ? { worktreeId: entry.worktreeId } : {}),
        firstStateStartedAt: entry.firstStateStartedAt!,
        seenAt: previous[agent.paneKey]?.seenAt ?? window.now
      } as RememberedSession
      // seenAt moves only once a session is old enough to be forgotten, so an unchanged read changes nothing.
      if (window.now - next[agent.paneKey].seenAt >= FORGET_SESSION_AFTER_MS / 2) next[agent.paneKey].seenAt = window.now
    }
  }
  const same = Object.keys(next).length === Object.keys(previous).length &&
    Object.entries(next).every(([paneKey, session]) => JSON.stringify(session) === JSON.stringify(previous[paneKey]))
  return same ? previous : next
}

/** The window's sleep marks for its chats, as its status bridge writes them once the census has come
 *  (structured-agent-session-status-feed.ts:81-108, 281-284 getSessionSleepState: a listed chat's
 *  agentSessionStatusSleptAt, an unlisted one null; StructuredAgentSessionStatusBridge.tsx:223, keyed by
 *  structuredTabPaneKey). */
export function sleepMarks(tabs: TabSnapshot[], statusSleep: Record<string, AgentSessionSleepFields>): Record<string, number | null> {
  const marks: Record<string, number | null> = {}
  for (const snapshot of tabs) {
    for (const tab of snapshot.tabs ?? []) {
      if (tab.type !== 'agent-session' || !tab.sessionId) continue
      const fields = statusSleep[tab.sessionId]
      marks[chatPaneKey(tab.sessionId)] = fields ? agentSessionStatusSleptAt(fields) : null
    }
  }
  return marks
}

/** The window facts organize() needs, from worktree.ps and session.tabs.listAll. Facts no read carries go in `gaps`. */
export function windowFacts(window: WindowReads, gaps: string[]): WindowFacts {
  const tabsByWorktree: Record<string, { id: string }[]> = {}
  const browserTabsByWorktree: Record<string, { id: string }[]> = {}
  const structured = new Set<string>()
  const sleptAt = window.sleptAtByPaneKey ?? (window.statusSleep ? sleepMarks(window.tabs, window.statusSleep) : undefined)
  for (const snapshot of window.tabs) {
    for (const tab of snapshot.tabs ?? []) {
      // terminal-tab-types: tabsByWorktree holds the workspace's terminal tabs; browserTabsByWorktree its pages.
      if (tab.type === 'terminal') (tabsByWorktree[snapshot.worktree] ??= []).push({ id: tab.id })
      if (tab.type === 'browser') (browserTabsByWorktree[snapshot.worktree] ??= []).push({ id: tab.id })
      // visible-worktree-activity-inputs.ts:60-81: a chat keeps its workspace awake only with an explicit null sleptAt.
      // Without the window's marks, every listed chat reads as answered awake: the bridge's unidentified-owner
      // fallback (structured-chat-slept-at.ts:7).
      // structured-agent-session-tabs.ts:277 structuredTabPaneKey: the chat's pane key, chatPaneKey(entityId).
      const mark = sleptAt && tab.sessionId ? sleptAt[chatPaneKey(tab.sessionId)] : null
      if (tab.type === 'agent-session' && tab.sessionId && mark === null) structured.add(snapshot.worktree)
    }
  }
  if (!sleptAt) gaps.push("structured chat sleep marks (agentSession.subscribeStatus's census has not come): every listed chat counts as awake")
  const livePty = new Set<string>()
  const liveAgent = new Set<string>()
  for (const row of window.ps.worktrees) {
    // runtime-worktree-contracts.ts: liveTerminalCount and hasAttachedPty are the host's own live-PTY facts.
    if ((row.liveTerminalCount ?? 0) > 0 || row.hasAttachedPty) livePty.add(row.worktreeId)
    // worktree-activity-state.ts:69-92 getLiveAgentStatusByWorktreeId: a fresh agent that is not done.
    if ((row.agents ?? []).some((agent) => isFreshNonDoneAgentStatus(entryOf(agent, row.worktreeId), window.now))) {
      liveAgent.add(row.worktreeId)
    }
  }
  gaps.push('bot listings (useBotListedWorktreeIdentities): not rebuilt yet; no workspace is listed under a bot')
  return {
    tabsByWorktree,
    browserTabsByWorktree,
    worktreeIdsWithLivePty: livePty,
    worktreeIdsWithLiveAgent: liveAgent,
    worktreeIdsWithStructuredChat: structured,
    botListedWorktreeIdentities: new Set()
  }
}

/** A card's agent rows (WorktreeCardAgents.tsx): worktree.ps's rows for the workspace in Orca's card order, as Orca's
 *  lineage tree; at launch every child list is collapsed, so the roots are drawn, each with its child count. */
export function cardAgentRows(
  row: PsRow | undefined,
  now: number,
  showModels: boolean,
  compact = false,
  models: Record<string, string> = {},
  starts?: SessionReads
): AgentRowFacts[] {
  const rows = dashboardRows(row, now, models, starts)
  const tree = buildAgentRowLineageTree(rows) // agent-row-display-index.ts:150
  const agents = new Map((row?.agents ?? []).map((agent) => [agent.paneKey, agent]))
  const signals = collapsedChildSignals(tree.childrenByParentPaneKey)
  // One row and, opened, its children (WorktreeCardAgents.tsx AgentBranches and AgentBranchChildren); lineage may cycle,
  // so a pane is drawn once on any one branch.
  const facts = (one: DashboardAgentRow, seen: ReadonlySet<string>): AgentRowFacts => {
    const agent = agents.get(one.paneKey)
    const within = new Set(seen).add(one.paneKey)
    const kids = (tree.childrenByParentPaneKey.get(one.paneKey) ?? []).filter((child) => !within.has(child.paneKey))
    const { active, idle } = partitionIdleChildren(kids)
    const model = one.entry.model?.trim() ?? ''
    return {
      key: one.paneKey,
      // DashboardAgentRow.tsx:167, the conversation name first (useAgentRowConversationName), else the prompt's text.
      title: agent?.conversationName?.trim() || getAgentRowPrimaryText(one.entry),
      dot: agentRowDisplayDotState(one),
      agentType: one.agentType,
      model: showModels && model ? model : null, // DashboardAgentRow.tsx:356
      ...(compact ? compactRowLines(one, now) : fullRowLines(one, now)),
      children: kids.length || null,
      childrenFolded: kids.length > 0,
      childRows: active.map((child) => facts(child, within)),
      idleRows: idle.map((child) => facts(child, within)),
      childSignal: signals.get(one.paneKey) ?? null
    }
  }
  return tree.rootRows.map((root) => facts(root, new Set()))
}

/** worktree-card-idle-child-agents.tsx:13-28 partitionIdleChildAgents (the file is a React component; its rule is
 *  this, line for line): two or more idle children fold behind "N idle", one stays among the others. */
const MIN_IDLE_CHILDREN_TO_GROUP = 2
function partitionIdleChildren(children: DashboardAgentRow[]): { active: DashboardAgentRow[]; idle: DashboardAgentRow[] } {
  const idle = children.filter((agent) => agentRowDisplayDotState(agent) === 'idle')
  if (idle.length < MIN_IDLE_CHILDREN_TO_GROUP) return { active: children, idle: [] }
  return { active: children.filter((agent) => agentRowDisplayDotState(agent) !== 'idle'), idle }
}

/** worktree-card-idle-child-agents.tsx:30-66 buildCollapsedChildAgentSignalStates, line for line: each parent's most
 *  urgent descendant state that is not quiet, in Orca's summary order (worktree-card-agent-summary.ts:13-27). */
const SUMMARY_STATE_ORDER = ['waiting', 'blocked', 'permission', 'failed', 'working', 'monitoring', 'unconfirmed',
  'interrupted', 'done', 'unverifiable', 'idle'] as const
const QUIET_CHILD_STATES: ReadonlySet<string> = new Set(['idle', 'done', 'unverifiable'])
const SUMMARY_STATE_RANK = new Map<string, number>(SUMMARY_STATE_ORDER.map((state, rank) => [state, rank]))
function collapsedChildSignals(childrenByParentPaneKey: ReadonlyMap<string, readonly DashboardAgentRow[]>): ReadonlyMap<string, string> {
  const bestRankByPaneKey = new Map<string, number>()
  const visiting = new Set<string>()
  const bestDescendantRank = (paneKey: string): number => {
    const cached = bestRankByPaneKey.get(paneKey)
    if (cached !== undefined) return cached
    if (visiting.has(paneKey)) return Infinity
    visiting.add(paneKey)
    let best = Infinity
    for (const child of childrenByParentPaneKey.get(paneKey) ?? []) {
      const childRank = SUMMARY_STATE_RANK.get(agentRowDisplayDotState(child)) ?? Infinity
      best = Math.min(best, childRank, bestDescendantRank(child.paneKey))
    }
    visiting.delete(paneKey)
    bestRankByPaneKey.set(paneKey, best)
    return best
  }
  const signalStates = new Map<string, string>()
  for (const parentPaneKey of childrenByParentPaneKey.keys()) {
    const top = SUMMARY_STATE_ORDER[bestDescendantRank(parentPaneKey)]
    if (top && !QUIET_CHILD_STATES.has(top)) signalStates.set(parentPaneKey, top)
  }
  return signalStates
}

/** A workspace's agent rows as Orca's window holds them (useWorktreeAgentRows): every ps agent of it, each dated by its
 *  session's first start (worktree-agent-rows.ts:116, agentEntrySessionStartedAt over the entry's accepted
 *  firstStateStartedAt; see datedEntry), in the card's order (worktree-agent-rows.ts:182). */
export function dashboardRows(
  row: PsRow | undefined,
  now: number,
  models: Record<string, string> = {},
  starts?: SessionReads
): DashboardAgentRow[] {
  const rows: DashboardAgentRow[] = (row?.agents ?? []).map((agent) => {
    const entry = datedEntry(agent, row!.worktreeId, starts)
    // A chat's pane key addresses its session (chat-pane-address.ts chatPaneKey); its status record holds the model.
    const session = chatPaneKeySessionId(agent.paneKey)
    const model = session ? models[session] : undefined
    if (model) entry.model = model
    return {
      paneKey: agent.paneKey,
      entry,
      tab: { id: agent.paneKey } as DashboardAgentRow['tab'],
      agentType: (agent.agentType ?? 'unknown') as DashboardAgentRow['agentType'],
      rowSource: 'live',
      state: resolveAgentRowState(entry, now, agent.hasLivePty === true),
      startedAt: agentEntrySessionStartedAt(entry)
    }
  })
  rows.sort(compareWorktreeAgentRows) // worktree-agent-rows.ts:182
  return rows
}

/** How a card draws its agents (WorktreeCardAgents.tsx:60-90 and default-workspace-card.json `inlineAgents`). */
export function cardAgentsMode(ui: Partial<PersistedUIState>, settings: OrcaReads['settings'], count: number): CardAgentsMode {
  if (count === 0) return 'none'
  // ui-slice-hydration-actions.ts:152: the window holds the normalized list; an absent one is the default's.
  const props: string[] = normalizeWorktreeCardProperties(ui.worktreeCardProperties)
  // worktree-card-style.ts selectSavedWorktreeCardStyle
  const style = settings?.experimentalNewWorktreeCardStyle !== true ? 'classic' : settings.experimentalWorktreeCardV2 === true ? 'v2' : 'v1'
  const compactCards = style === 'classic' && settings?.compactWorktreeCards === true
  if (!props.includes('inline-agents') || compactCards) return 'none'
  const compactAgents = (ui.agentActivityDisplayMode ?? 'compact') === 'compact'
  // :73-75 foldedInNewStyle; :160 a classic card in compact mode with more than one root draws a folded summary.
  if (compactAgents && (style !== 'classic' || count > 1)) return 'folded'
  return 'rows'
}

// Orca's English for the row's words (the default locale's strings in DashboardAgentRow.tsx and its parts).
const STOPPING = 'Stopping…'
const MONITORING = 'Monitoring background tasks' // AgentStateDot.tsx:29-30 agentStateLabel('monitoring')

/** A full row's time, tool line and message (DashboardAgentRow.tsx:163-238, 388-412). */
function fullRowLines(agent: DashboardAgentRow, now: number): Pick<AgentRowFacts, 'time' | 'line' | 'message' | 'interrupted'> {
  const entry = agent.entry
  // :50-60 formatTimeAgo, :62-69 rowNoUpdateLabel, :222-225 the timestamp slot.
  const ago = (at: number) => (now - at < 60_000 ? 'just now' : `${formatCompactDuration(now - at)} ago`)
  const dot = agentRowDisplayDotState(agent)
  const startedAt = agent.startedAt > 0 ? agent.startedAt : null
  const doneAt = lastEnteredDoneAt(agent)
  const time =
    dot === 'unverifiable'
      ? `No update in ${formatCompactDuration(now - agentStatusEvidenceObservedAt(entry))}`
      : doneAt !== null ? ago(doneAt) : startedAt !== null ? ago(startedAt) : null
  // :176-187 the tool step, and :388-403 the status line that stands in for it.
  const monitoring = agent.state === 'working' && entry.workingMode === 'monitoring'
  const stopping =
    agentStopDisplayStatus({ working: agent.state === 'working', hostStopping: entry.mainAgent?.stopping === true }) === 'stopping'
      ? STOPPING
      : null
  const showsTool = showsAgentToolPreview(agent.state) && !monitoring && stopping === null
  const { presentation } = resolveRowProgramStatus(agent)
  const toolName = showsTool ? agentToolDisplayName(entry.toolName) : ''
  const toolInput = showsTool ? agentRowToolInput(entry, agent.state) || presentation.message || '' : ''
  const status =
    stopping ??
    (presentation.attention ? programStatusAttentionLine(presentation.attention) : null) ??
    (agent.state === 'blocked' && entry.programStatus?.state === 'blocked'
      ? programStatusAttentionLine({
          ...(entry.programStatus.kind ? { kind: entry.programStatus.kind } : {}),
          ...(presentation.message ? { message: presentation.message } : {})
        })
      : null)
  // DashboardAgentRowToolStep.tsx:21-33: the status line, else the tool, else nothing.
  const line = status ?? (showsTool && (toolName || toolInput) ? [toolName, toolInput].filter(Boolean).join(' ') : null)
  // DashboardAgentRowMessage.tsx:24-45: "interrupted" before the message; a user's Stop has its own name.
  const interrupted = agentVerdictDisplayMark(entry) === 'interrupted' ? (agentMainAgentVerdict(entry) === 'cancellation' ? 'user' : 'other') : null
  return { time, line, message: entry.lastAssistantMessage?.trim() || null, interrupted }
}

/** A compact row's age and status line (worktree-card-compact-agent-row.tsx:43-100), in the default locale. */
function compactRowLines(agent: DashboardAgentRow, now: number): Pick<AgentRowFacts, 'time' | 'line' | 'message' | 'interrupted'> {
  const doneAt = lastEnteredDoneAt(agent)
  const startedAt = agent.startedAt > 0 ? agent.startedAt : agent.entry.stateStartedAt
  const at = doneAt ?? (startedAt > 0 ? startedAt : null)
  const status = compactAgentStatusLine({
    entry: agent.entry,
    state: agent.state,
    presentation: resolveRowProgramStatus(agent).presentation,
    now,
    labels: { stopping: STOPPING, monitoring: MONITORING }
  })
  return { time: at === null ? null : formatShortTimeAgo(at, now), line: status || formatAgentTypeLabel(agent.agentType), message: null, interrupted: null }
}
