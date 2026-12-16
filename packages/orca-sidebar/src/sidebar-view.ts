// What Orca's sidebar shows for one world, at the state a fresh Orca window starts in: the parity check's oracle
// (tools/orca-parity). Orca's own code decides every order, group, fold, filter and fact (lift/); this file only
// puts the shipped reads where Orca's window keeps them and calls that code the way Orca's components do, citing the
// Orca 1.4.310 lines it stands for. A fact no shipped read carries is named in `gaps`, never guessed.
//
// A world is a set of answers to Orca's read methods (tools/orca-parity/README.md): the organizer's eleven, worktree.ps,
// session.tabs.listAll and bots.list, plus the pairing-local view fields ui.get leaves out (profile-state.db's `ui`).
import type { PersistedUIState } from '../lift/src/shared/orca-profiles/persisted-ui-state-types'
import type { OrcaReads } from './organize'
import { tabAgentStatus, type PsRow, type TabSnapshot } from './card-agents'
import type { AgentRowFacts, BotsPlan, CardPart } from './panel-types'
import type { BotReads } from './bots-view'
import { planPanel } from './panel'
import { workspaceOptions } from './workspace-options'
import type { WorkspaceOptionsMenu } from './panel-types'
import { agentsList, agentsOptions, windowThreads, type WindowPane } from './agents-view'
import { inboxOn, planInbox } from './inbox-view'
import { entryOf, type PsAgent } from './card-agents'
import type { AgentStateHistoryEntry } from '../lift/src/shared/agent-status/lifecycle/agent-state-history'
import type { AgentsPlan } from './panel-types'

export type World = {
  name: string
  about?: string
  /** The clock the world is read at (ms): Orca's row states decay against it. */
  now: number
  reads: OrcaReads
  /** profile-state.db `ui`, the pairing-local fields only (ui.get pins them to the caller's own). */
  uiLocal?: Partial<PersistedUIState>
  ps: { worktrees: PsRow[] }
  tabs: TabSnapshot[]
  bots?: Record<string, unknown>
  /** bots.groups.list .groups; absent when the world did not read it. */
  botGroups?: unknown[]
  /** Each bot's bots.chatTree, by bot id. */
  botChatTrees?: Record<string, unknown>
  /** Each counted bot's bots.items.owner.list ({ botId, summary: true }), by bot id; absent when not read (Orca answers
   *  it to its owner only, so a live snapshot over the socket has none). */
  botItems?: Record<string, unknown>
  /** bots.access.list's waiting requests; absent when not read. */
  accessRequests?: unknown[]
  /** agentSession.subscribeStatus's census (its first `snapshot` frame with sessions): each chat's status record. */
  status?: { sessions: { sessionId: string; model?: string; sleptAt?: number; hostExecutionOwned?: true }[] }
  /** Fixture worlds only: window state no shipped read carries, set so a world can exercise it. */
  window?: {
    structuredChatSleptAtByPaneKey?: Record<string, number | null>
    /** Each agent pane's state history as Orca's window holds it (AgentStatusEntry.stateHistory), by pane key: the
     *  window builds its Agents list from it, and no read serves it. With it the oracle builds the window's own threads;
     *  the world's ps rows carry the verdicts that window publishes (make_worlds.ts). */
    agentHistory?: Record<string, AgentStateHistoryEntry[]>
  }
}

export type AgentRowView = AgentRowFacts

export type ViewRow =
  | { kind: 'header'; key: string; name: string; count: number | null; depth: number; folded: boolean }
  | {
      kind: 'card'
      id: string
      name: string
      depth: number
      lineage: { children: number; folded: boolean } | null
      /** What the card draws of its agents: one row each, nothing (folded behind its marks), or none listed. */
      agents: 'rows' | 'folded' | 'none'
      rows: AgentRowView[]
      /** What Orca's card template draws on the card (card-facts.ts), in its order. */
      parts: CardPart[]
    }
  | { kind: 'notice'; key: string; text: string }

export type View = {
  body: 'workspaces'
  rows: ViewRow[]
  hiddenProjects: string[]
  sleeping: 'off' | 'applied' | 'not-applied'
  /** The settings this view was organized with: ui.get's plus the pairing-local ones. */
  settings: Record<string, unknown>
  gaps: string[]
  /** Orca's Bots section (bots-view.ts). */
  bots: BotsPlan | null
  /** The projects' own head (SidebarHeader.tsx:87-121): its title, and its fold while Bots is shown. */
  projectsHead: { title: string; foldable: boolean; folded: boolean }
  /** Orca's Agents body at launch (search empty, every group open). */
  agents: AgentsPlan | null
  /** Orca's Workspace options menu (workspace-options-menu-items.tsx), as lines: what each row says and its value. */
  options: string[]
}

/** The Workspace options menu as the lines both sides compare: the button's words, then per section its heading and
 *  each row's key, words and value (a choice's value and its choices' words, a toggle's state, a group's checked rows). */
export function optionLines(menu: WorkspaceOptionsMenu): string[] {
  const lines = [`button|${menu.label}`]
  if (menu.clearProjectFilter) lines.push('clearProjectFilter')
  for (const section of menu.sections) {
    lines.push(`section|${section.section}|${section.heading ?? ''}`)
    for (const item of section.items) {
      switch (item.kind) {
        case 'choice':
          lines.push(`${item.key}|${item.label}|${item.value}|${item.choices.map((c) => c.label).join(',')}`)
          break
        case 'toggle':
          lines.push(`${item.key}|${item.label}|${item.checked}`)
          break
        case 'projects':
          lines.push(`${item.key}|${item.label}|${item.valueLabel}|${item.projects.map((p) => `${p.checked ? '+' : '-'}${p.name}`).join(',')}`)
          break
        case 'properties':
          lines.push(`${item.key}|${item.label}|${item.valueLabel ?? ''}|${item.detailsRow ?? ''}|${
            item.properties.map((p) => `${p.checked ? '+' : '-'}${p.label}`).join(',')}|model ${item.agentModel}|${
            item.activityLayout ? `${item.activityLayout.value} of ${item.activityLayout.choices.map((c) => c.label).join(',')}` : ''}`)
          break
      }
    }
  }
  return lines
}

/** The window's status entries for a world: each ps agent row's entry with the history the window holds. */
export function windowPanes(world: World): WindowPane[] {
  const history = world.window?.agentHistory ?? {}
  return world.ps.worktrees.flatMap((row) => (row.agents ?? []).map((agent) => {
    const entry = entryOf(agent as PsAgent, row.worktreeId)
    entry.stateHistory = history[agent.paneKey] ?? []
    return { entry, worktreeId: row.worktreeId, hasLivePty: agent.hasLivePty === true }
  }))
}

/** The Agents body as Orca's window lists it. A fixture world gives the window's state history, so the threads are the
 *  window's own (use-agent-pane-threads.ts); a live snapshot has only what ps serves, so its view is the window's
 *  published verdicts (the same composition Fire's page draws, agents-view.ts planAgents). */
function agentsView(world: World, ui: Partial<PersistedUIState>, plan: AgentsPlan | null): AgentsPlan | null {
  if (!plan || !world.window?.agentHistory) return plan
  const built = windowThreads(windowPanes(world), world.reads, ui.acknowledgedAgentsByPaneKey ?? {}, {}, world.now)
  // The inbox over the window's own threads, at the start of a visit (no ranks committed, search empty).
  const inbox = inboxOn(world.reads.settings) ? planInbox(built, { ...world.reads, bots: botReads(world) }, ui, { query: '', ranks: new Map() }, 'window', world.now).plan : null
  return { ...plan, ...agentsList(built, world.reads, ui, agentsOptions(ui), world.now), inbox }
}

/** The bot reads as the engine serves them (orca_chat.py _organizer_bots). */
export function botReads(world: World): BotReads | undefined {
  if (!world.bots) return undefined
  return {
    listing: world.bots as BotReads['listing'],
    groups: (world.botGroups ?? null) as BotReads['groups'],
    chatTrees: (world.botChatTrees ?? {}) as BotReads['chatTrees'],
    items: (world.botItems ?? {}) as BotReads['items'],
    accessRequests: (world.accessRequests ?? null) as BotReads['accessRequests']
  }
}

/** ui.get's document with the pairing-local fields put back (pairing-local-ui-fields.ts: "pin local values on
 *  ui.get"); the window reads the whole document (ui-slice-hydration-actions.ts). */
export function fullUi(world: World): Partial<PersistedUIState> {
  return { ...world.reads.ui, ...(world.uiLocal ?? {}) }
}

/** Each chat's model from the status census, as Orca's status projection copies it (structured-agent-session-status-
 *  projection.ts:162: `...(summary.model ? { model: summary.model } : {})`). */
export function statusModels(world: World): Record<string, string> {
  const models: Record<string, string> = {}
  for (const session of world.status?.sessions ?? []) {
    if (typeof session.model === 'string' && session.model) models[session.sessionId] = session.model
  }
  return models
}

/** Each chat's Sleep fields from the status census (agent-session-status-slept-at.ts AgentSessionSleepFields), as the
 *  engine serves them (orca_chat.py organizer_reads, window.statusSleep). */
export function statusSleep(world: World): Record<string, { sleptAt?: number; hostExecutionOwned?: true }> {
  const out: Record<string, { sleptAt?: number; hostExecutionOwned?: true }> = {}
  for (const s of world.status?.sessions ?? []) {
    out[s.sessionId] = {
      ...(typeof s.sleptAt === 'number' ? { sleptAt: s.sleptAt } : {}),
      ...(s.hostExecutionOwned === true ? { hostExecutionOwned: true as const } : {})
    }
  }
  return out
}

export function sidebarView(world: World): View {
  const ui = fullUi(world)
  const bots = botReads(world)
  const reads: OrcaReads = { ...world.reads, ui, ...(bots ? { bots } : {}) }
  // Fire's panel reader with the window reads: the same composition Fire's page calls (packages/side-pane/src/OrcaPanel.tsx).
  const plan = planPanel(reads, undefined, {
    ps: world.ps,
    tabs: world.tabs,
    now: world.now,
    ...(world.window?.structuredChatSleptAtByPaneKey ? { sleptAtByPaneKey: world.window.structuredChatSleptAtByPaneKey } : {}),
    models: statusModels(world),
    // Orca's window dates each agent by the first start it accepted (agentStatusByPaneKey's firstStateStartedAt), which
    // a terminal tab's agentStatus carries from that window; a fresh window has accepted no other.
    agentStatus: tabAgentStatus(world.tabs),
    ...(world.status ? { statusSleep: statusSleep(world) } : {})
  })
  const projectsFolded = plan.bots?.projectsFolded === true
  const rows: ViewRow[] = (projectsFolded ? [] : plan.rows).map((row): ViewRow => {
    switch (row.kind) {
      case 'header':
        return { kind: 'header', key: row.collapseKey, name: row.name, count: row.count, depth: row.depth, folded: row.collapsed }
      case 'workspace':
        return {
          kind: 'card',
          id: row.id,
          // The name the card shows: its template's Title (card-facts.ts) where the card has parts.
          name: row.parts.find((part) => part.part === 'Title')?.text ?? row.name,
          depth: row.depth,
          lineage: row.lineageChildren ? { children: row.lineageChildren, folded: row.lineageCollapsed } : null,
          agents: row.agents,
          rows: [...row.agentRows],
          parts: [...row.parts]
        }
      case 'notice':
        return { kind: 'notice', key: row.key, text: row.text }
    }
  })
  return {
    body: 'workspaces',
    rows,
    hiddenProjects: projectsFolded ? [] : plan.hiddenProjects.map((project) => project.name),
    sleeping: plan.sleepingFilter,
    settings: {
      groupBy: ui.groupBy,
      sortBy: ui.sortBy,
      projectOrderBy: ui.projectOrderBy,
      hideSleepingWorkspaces: ui.hideSleepingWorkspaces,
      manualRepoOrder: ui.manualRepoOrder ?? [],
      showAgentModels: ui.showAgentModels ?? false,
      worktreeCardProperties: ui.worktreeCardProperties,
      agentActivityDisplayMode: ui.agentActivityDisplayMode
    },
    gaps: [...plan.gaps, ...(plan.bots?.gaps ?? [])],
    bots: plan.bots,
    agents: agentsView(world, ui, plan.agents),
    options: optionLines(workspaceOptions(reads, ui)),
    projectsHead: {
      title: ui.groupBy === 'repo' ? 'Projects' : 'Workspaces',
      foldable: plan.bots?.shown === true,
      folded: plan.bots?.projectsFolded === true
    }
  }
}
