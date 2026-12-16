// Fire's panel reader: Orca's organized rows, as plain data Fire's side panel draws (packages/side-pane/src/OrcaPanel.tsx).
//
// Nothing here decides an order, a group, a fold or a filter. organize() (Orca's own code) decides the rows; this file
// names them for drawing, the way Orca's row components name them, and each name cites the Orca v1.4.308 line it
// stands for. Two more pieces of Orca are carried for the panel: the "Hidden projects (N)" section under the list
// (HiddenProjectsSectionSurface.tsx) and the order of the agents inside a workspace card (worktree-agent-row-order.ts).
//
// The panel imports this as one generated module (src/generated/organizer.js, tools/bundle.mjs): Orca's renderer
// imports itself as '@/…', which in Fire's page, tests and typecheck is the composer's tree.
import type { Repo } from '../lift/src/shared/repository/repo-types'
import type { HostSectionRow } from '../lift/src/shared/sidebar-list/hosts/host-section-rows'
import type { GroupHeaderRow } from '../lift/src/shared/sidebar-list/row-types'
import type { DashboardAgentRow } from '../lift/src/renderer/src/components/dashboard/rows/dashboard-agent-row'
import { isRepoHidden, userManagedRepos } from '../lift/src/shared/project/catalog/hidden-projects'
import { compareWorktreeAgentRows } from '../lift/src/renderer/src/components/sidebar/workspace-card/activity/worktree-agent-row-order'
import type { PersistedUIState } from '../lift/src/shared/orca-profiles/persisted-ui-state-types'
import { PAIRING_LOCAL_UI_FIELDS } from '../lift/src/shared/remote-runtime/pairing/pairing-local-ui-fields'
import { getDefaultUIState } from '../lift/src/shared/orca-profiles/constants'
import { organize, type OrcaReads } from './organize'
export { workspaceOptions, workspaceOptionWrite } from './workspace-options'
import { planBots, type BotPsRow } from './bots-view'
import { agentsOptions, planAgents } from './agents-view'
import { cardAgentRows, cardAgentsMode, dashboardRows, windowFacts, type PsRow, type WindowReads } from './card-agents'
import type { SlotWindow } from './title-status'
import type { Worktree } from '../lift/src/shared/worktree/types'
import { isInactiveWorkspace } from '../lift/src/renderer/src/lib/workspace/activity/worktree-activity-state'
import { CARD_WINDOW_GAPS, cardParts, type CardInputs } from './card-facts'
import { folderWorkspaceToWorktree } from '../lift/src/shared/folder-workspaces/folder-workspace-worktree'
import { PINNED_GROUP_KEY } from '../lift/src/shared/sidebar-list/sections/group-keys'
import type { AgentRowFacts, CardAgentsMode, CardChatFacts, LineageFrame, PanelPlan, PanelRow } from './panel-types'
import { buildLineageRowProjection } from '../lift/src/renderer/src/components/sidebar/worktree-list/listing/lineage-row-projection'
import { getRenderRowKey } from '../lift/src/renderer/src/components/sidebar/worktree-list/listing/render-row'
import { selectDrawnWorktreeCardStyle } from '../lift/src/renderer/src/store/appearance/worktree-card-style'
import { normalizeWorktreeCardProperties } from '../lift/src/shared/worktree/row-display/card-properties'
import type { WorktreeGroupBy } from '../lift/src/shared/sidebar-list/row-types'

export type { OrcaReads } from './organize'
export type { WindowReads, RememberedSession } from './card-agents'
export { rememberSessionStarts } from './card-agents'
export type * from './panel-types'
// Orca's tree connectors for one card (lineage-guides.tsx), drawn by the page from a card's frame.
export { LineageGuides } from '../lift/src/renderer/src/components/sidebar/worktree-list/rows/lineage-guides'

// header-visuals.ts:19-115: the headers the planner leaves unnamed are named from their icon, in Orca's English.
const PR_GROUP_LABEL: Record<string, string> = {
  done: 'Done',
  'in-review': 'In review',
  'in-progress': 'In progress',
  closed: 'Closed'
}

function headerName(row: GroupHeaderRow): string {
  if (row.label) return row.label
  switch (row.icon.kind) {
    case 'pinned':
      return 'Pinned'
    case 'all':
      return 'All'
    case 'other-windows':
      return 'In other windows' // header-visuals.ts:78-84; only with popped-out windows, which Fire does not read
    case 'pr-status':
      return PR_GROUP_LABEL[row.icon.prGroup] ?? row.key
    case 'workspace-status':
      return row.icon.status // the planner names status headers (row.label); its id stands in only without one
    default:
      return row.key
  }
}

// ImportedWorktreesVisibilityLine.tsx:108-112 and NewExternalWorktreesInboxLine.tsx:54-58, with their counts.
const plural = (count: number, one: string, many: string) => (count === 1 ? one : many).replace('{{count}}', String(count))

type Agents = (id: string) => { agents: CardAgentsMode; agentRows: readonly AgentRowFacts[] }
const NO_AGENTS: Agents = () => ({ agents: 'none', agentRows: [] })

function panelRow(row: HostSectionRow, collapsed: ReadonlySet<string>, agentsOf: Agents, card: CardInputs | null, frame: LineageFrame): PanelRow | null {
  switch (row.type) {
    case 'host-header':
      // No host sections are drawn while host labels are an empty fact (empty-facts.ts); kept for when they are.
      return { kind: 'header', key: row.key, collapseKey: row.key, name: row.label, count: null, depth: 0, collapsed: collapsed.has(row.key) }
    case 'header': {
      const collapseKey = row.collapseKey ?? row.key // header-event-guards.ts:58
      return {
        kind: 'header',
        key: row.key,
        collapseKey,
        name: headerName(row),
        count: row.count,
        depth: row.projectGroupDepth ?? 0,
        collapsed: collapsed.has(collapseKey)
      }
    }
    case 'item': {
      const agents = agentsOf(row.worktree.id)
      return {
        kind: 'workspace',
        key: row.rowKey,
        id: row.worktree.id,
        name: row.worktree.displayName || row.worktree.branch || row.worktree.path,
        depth: row.groupDepth + row.depth,
        lineageKey: row.lineageGroupKey ?? null,
        lineageChildren: row.lineageChildCount,
        lineageCollapsed: !!row.lineageCollapsed,
        ...agents,
        parts: card
          ? cardParts(
              {
                worktree: row.worktree,
                repo: row.repo,
                hostContextLabel: row.hostContextLabel,
                showProjectName: row.showProjectName,
                inPinnedSection: row.sectionKey === PINNED_GROUP_KEY,
                groupBy: card.ui.groupBy,
                lineageChildCount: row.lineageChildCount,
                lineageCollapsed: !!row.lineageCollapsed,
                lineageToggle: !!row.lineageGroupKey,
                agentCount: agents.agentRows.length,
                ...(card.slotWindow
                  ? { slot: { window: card.slotWindow, descendants: row.lineageDescendantIdentities, childIds: (row.lineageChildRefs ?? []).map((ref) => ref.id) } }
                  : {})
              },
              card
            ).parts
          : [],
        frame
      }
    }
    case 'folder-workspace': {
      const agents = agentsOf(`folder:${row.folderWorkspace.id}`)
      return {
        kind: 'workspace',
        key: row.key,
        // Fire's tree names a folder workspace 'folder:<id>' (engine/fire_engine/workspace_sidebar.py, _folder_row).
        id: `folder:${row.folderWorkspace.id}`,
        name: row.folderWorkspace.name,
        depth: row.groupDepth + row.depth,
        lineageKey: row.lineageGroupKey ?? null,
        lineageChildren: row.lineageChildCount ?? 0,
        lineageCollapsed: !!row.lineageCollapsed,
        ...agents,
        parts: card
          ? cardParts(
              {
                // folder-row.tsx:96, 166-201: the folder drawn as a workspace card without a repo.
                worktree: folderWorkspaceToWorktree(row.folderWorkspace),
                repo: undefined,
                hostContextLabel: row.hostContextLabel,
                inPinnedSection: false,
                groupBy: card.ui.groupBy,
                lineageChildCount: row.lineageChildCount ?? 0,
                lineageCollapsed: !!row.lineageCollapsed,
                lineageToggle: !!row.lineageGroupKey,
                agentCount: agents.agentRows.length,
                ...(card.slotWindow
                  ? { slot: { window: card.slotWindow, descendants: row.lineageDescendantIdentities, childIds: (row.lineageChildRefs ?? []).map((ref) => ref.id) } }
                  : {})
              },
              card
            ).parts
          : [],
        frame
      }
    }
    case 'imported-worktrees-card': {
      const count =
        row.placement === 'repo-group'
          ? row.hiddenWorktrees.length
          : row.projects.reduce((sum, project) => sum + project.hiddenWorktrees.length, 0)
      return { kind: 'notice', key: row.key, text: plural(count, 'Hiding {{count}} discovered worktree', 'Hiding {{count}} discovered worktrees') }
    }
    case 'new-external-worktrees-inbox': {
      const count = row.inboxWorktrees.length
      return { kind: 'notice', key: row.key, text: plural(count, '{{count}} hidden worktree', '{{count}} hidden worktrees') }
    }
    case 'pending-creation':
      return null // pending creations are an empty fact: never produced here
    case 'project-window-marker':
      // A project popped out into its own Orca window (row-types.ts:143-157, 1.4.310): which window owns a project is
      // window state no shipped read carries, so the planner never makes this row here.
      return null
  }
}

// HiddenProjectsSectionSurface.tsx:22-28 (selectHiddenRepos, in a component file not carried) over useUserManagedRepos
// (user-managed-repos.ts:9-12): the hidden projects, the last hidden first, then by name.
function hiddenProjects(repos: readonly Repo[]): PanelPlan['hiddenProjects'] {
  return userManagedRepos(repos)
    .filter(isRepoHidden)
    .sort((a, b) => (b.hiddenAt ?? 0) - (a.hiddenAt ?? 0) || a.displayName.localeCompare(b.displayName))
    .map((repo) => ({ id: repo.id, name: repo.displayName }))
}

/** Each row's place in Orca's list: VirtualizedWorktreeViewport.tsx:85-110 (the drawn card style) and
 *  useLineageRowProjection (lineage-row-projection.ts:298-331: the status lane from the card properties), over the rows
 *  Orca's window draws. */
function lineageFrames(rows: readonly HostSectionRow[], groupBy: WorktreeGroupBy, ui: Partial<PersistedUIState>, settings: OrcaReads['settings']): LineageFrame[] {
  const cardStyle = selectDrawnWorktreeCardStyle({ settings, worktreeCardsIntroChoice: null } as Parameters<typeof selectDrawnWorktreeCardStyle>[0])
  const newCardStyle = cardStyle !== 'classic'
  const v2 = cardStyle === 'v2'
  const statusLane = newCardStyle && !v2 ? normalizeWorktreeCardProperties(ui.worktreeCardProperties).includes('status') : false
  const { frames } = buildLineageRowProjection(rows, groupBy, newCardStyle, statusLane, { v2 })
  return frames.map((frame, index) => {
    const root = rows[frame.root]
    const rootFrame = frames[frame.root]
    // lineage-row-projection.ts:257-259 hasHiddenLineageChildren, and :276 the family's rows.
    const folded = (root.type === 'item' || root.type === 'folder-workspace') && root.lineageCollapsed === true
    return {
      root: getRenderRowKey(root),
      family: rootFrame.end > frame.root || folded,
      last: rootFrame.end === index,
      left: frame.left,
      right: frame.right,
      before: frame.before,
      after: frame.after,
      closing: frame.closing,
      guides: frame.guides
    }
  })
}

/** What the cards' title-row slots read of the window (title-status.ts SlotWindow), from the same reads. */
function slotWindow(
  reads: OrcaReads,
  ui: Partial<PersistedUIState>,
  window: WindowReads,
  psById: ReadonlyMap<string, PsRow>,
  facts: NonNullable<ReturnType<typeof windowFacts>>
): SlotWindow {
  const worktrees = new Map<string, Worktree>(reads.worktrees.map((worktree) => [worktree.id, worktree]))
  const rows = new Map<string, DashboardAgentRow[]>()
  return {
    now: window.now,
    acks: ui.acknowledgedAgentsByPaneKey ?? {},
    rows: (id) => {
      let held = rows.get(id)
      if (!held) rows.set(id, (held = dashboardRows(psById.get(id), window.now, window.models, window)))
      return held
    },
    worktree: (id) => worktrees.get(id),
    sidebarStatus: (id) => psById.get(id)?.sidebarStatus,
    // use-worktree-sleep-state.ts:89-104 selectIsSleepingWorktree: the hide-sleeping predicate on the same inputs.
    sleeping: (id) =>
      isInactiveWorkspace(id, facts.tabsByWorktree, null, facts.browserTabsByWorktree, facts.worktreeIdsWithLiveAgent,
        facts.worktreeIdsWithStructuredChat, facts.worktreeIdsWithLivePty)
  }
}

/** Orca's sidebar for these reads, as rows to draw. The view is Orca's (ui.get); `over` names the fields of it the
 *  person chose in Fire (folds, filters, sort, grouping, and the pairing-local fields ui.get never serves), which stand
 *  over Orca's own and nothing else does. With `window` (worktree.ps, session.tabs.listAll and the clock), the sleeping
 *  filter is applied as Orca's window applies it and each card carries its agents as Orca's card draws them. */
export function planPanel(
  reads: OrcaReads,
  over?: Readonly<Record<string, unknown>>,
  window?: WindowReads,
  agentsWindow?: Readonly<{ query: string; collapsedGroupKeys: ReadonlySet<string>; inboxRanks?: ReadonlyMap<string, { at: number; top: boolean }> }>
): PanelPlan {
  const ui = over ? ({ ...reads.ui, ...over } as OrcaReads['ui']) : reads.ui
  const gaps: string[] = []
  const facts = window ? windowFacts(window, gaps) : undefined
  const result = organize({ ...reads, ui }, facts)
  const collapsed = new Set(ui.collapsedGroups ?? [])
  let agentsOf = NO_AGENTS
  let card: CardInputs | null = null
  if (window) {
    const psById = new Map<string, PsRow>(window.ps.worktrees.map((row) => [row.worktreeId, row]))
    card = {
      ui: ui as Partial<PersistedUIState>,
      settings: reads.settings,
      hasProjectGroups: reads.projectGroups.length > 0,
      slotWindow: slotWindow(reads, ui as Partial<PersistedUIState>, window, psById, facts!)
    }
    gaps.push(...CARD_WINDOW_GAPS)
    const showModels = (ui as Partial<PersistedUIState>).showAgentModels === true
    // Terminal (hook) agents' models reach only Orca's own window (agentStatus:set IPC, window-relay-guard.ts:126);
    // no read method carries them (worktree.ps, agent.list, session.tabs.listAll).
    if (showModels) gaps.push('terminal agent models (hook status reaches only Orca\'s window): no model on terminal agent rows')
    agentsOf = (id) => {
      // WorktreeCardAgents.tsx:138: compact rows in the compact layout, full rows otherwise.
      const compact = ((ui as Partial<PersistedUIState>).agentActivityDisplayMode ?? 'compact') === 'compact'
      const agentRows = cardAgentRows(psById.get(id), window.now, showModels, compact, window.models, window)
      return { agents: cardAgentsMode(ui as Partial<PersistedUIState>, reads.settings, agentRows.length), agentRows }
    }
  }
  const frames = lineageFrames(result.sectionRows, result.groupBy, ui as Partial<PersistedUIState>, reads.settings)
  const rows: PanelRow[] = []
  result.sectionRows.forEach((row, index) => {
    const drawn = panelRow(row, collapsed, agentsOf, card, frames[index])
    if (drawn) rows.push(drawn)
  })
  return {
    rows,
    hiddenProjects: hiddenProjects(reads.repos),
    collapsedGroups: [...collapsed],
    orca: result.orca,
    emptyFacts: result.emptyFacts.map((fact) => fact.name),
    sleepingFilter: result.sleepingFilter,
    gaps,
    bots: reads.bots
      ? planBots({
          bots: reads.bots,
          folderWorkspaces: reads.folderWorkspaces,
          ui: ui as Partial<PersistedUIState>,
          settings: reads.settings as { botsEnabled?: boolean },
          ps: window?.ps.worktrees as BotPsRow[] | undefined,
          now: window?.now ?? Date.now()
        })
      : null,
    // The Agents body, from the same reads (SidebarAgentsList.tsx); its search and folds are window state.
    agents: window
      ? planAgents(reads, ui as Partial<PersistedUIState>, window.ps.worktrees, window.now,
          { ...agentsOptions(ui as Partial<PersistedUIState>, agentsWindow?.query ?? '', agentsWindow?.collapsedGroupKeys),
            inboxRanks: agentsWindow?.inboxRanks })
      : null
  }
}

/** The fields each Orca client keeps for itself (pairing-local-ui-fields.ts): ui.get never serves them and ui.set drops
 *  them, so Fire keeps its own copy, as Orca's web client and phone do (web-ui-state.ts mergeHostWebUIState pins the
 *  client's own over the host's). The names, and Orca's defaults for a new profile, which Fire's copy starts from. */
export const PAIRING_LOCAL_FIELDS: readonly string[] = PAIRING_LOCAL_UI_FIELDS

export function pairingLocalDefaults(): Record<string, unknown> {
  const defaults = getDefaultUIState() as Record<string, unknown>
  return Object.fromEntries(PAIRING_LOCAL_UI_FIELDS.flatMap((field) => (field in defaults ? [[field, defaults[field]]] : [])))
}

/** A workspace card's chats in Orca's order for a card's agents: compareWorktreeAgentRows (started, then the tab's
 *  place, then when the tab was made, then its key). Only those four fields are read; a fact Fire does not have is
 *  left undefined, which the comparator reads as 0, as Orca's own does for a missing number. */
export function orderCardChats<T>(chats: readonly T[], facts: (chat: T) => CardChatFacts): T[] {
  const rows = chats.map((chat) => {
    const f = facts(chat)
    const row = {
      paneKey: f.key ?? '',
      startedAt: f.startedAt ?? undefined,
      tab: { sortOrder: f.tabSortOrder ?? undefined, createdAt: f.tabCreatedAt ?? undefined }
    } as unknown as DashboardAgentRow
    return { chat, row }
  })
  return rows.sort((a, b) => compareWorktreeAgentRows(a.row, b.row)).map((entry) => entry.chat)
}
