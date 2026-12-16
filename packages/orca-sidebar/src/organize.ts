// Fire's reader: shipped Orca reads in, Orca's own sidebar rows out.
//
// Nothing here decides an order, a group or a filter. It does two things:
//   1. Translation (Fire's own): put each shipped read where Orca's window keeps it, the way the window's hydration does.
//   2. Glue: call the copied Orca functions with the same arguments, in the same order, as Orca's React hooks do.
// Each step cites the Orca v1.4.308 line it stands for. A fact shipped Orca does not give stays empty (empty-facts.ts).
import pin from '../lift/ORCA-PIN.json'
import type { Repo } from '../lift/src/shared/repository/repo-types'
import type { Worktree, DetectedWorktreeListResult } from '../lift/src/shared/worktree/types'
import type { BotReads } from './bots-view'
import type { WorktreeLineage } from '../lift/src/shared/worktree/lineage-types'
import type { FolderWorkspace } from '../lift/src/shared/folder-workspaces/folder-workspace-types'
import type { ProjectGroup } from '../lift/src/shared/project/groups/project-group-types'
import type { Project, ProjectHostSetup } from '../lift/src/shared/project/project-types'
import type { GlobalSettings } from '../lift/src/shared/settings/global-settings-types'
import type { PersistedUIState } from '../lift/src/shared/orca-profiles/persisted-ui-state-types'
import type { Row, WorktreeGroupBy } from '../lift/src/shared/sidebar-list/row-types'
import type { HostSectionRow } from '../lift/src/shared/sidebar-list/hosts/host-section-rows'
import { getPinnedWorktreeDisplayPolicy } from '../lift/src/shared/sidebar-list/row-types'
import type { WorkspaceSortBy } from '../lift/src/shared/workspace-view/workspace-row-sort'
import { planSidebarRows } from '../lift/src/shared/sidebar-list/sidebar-row-plan'
import { rankWorktreesForSort, NO_LIVE_SMART_SORT_SOURCES } from '../lift/src/shared/sidebar-list/sorting/smart-sort'
import { withoutBotListedFolderWorkspaces } from '../lift/src/shared/sidebar-list/selection/visible-worktrees'
import {
  filterFolderWorkspacesForVisibleHosts,
  filterProjectGroupsForVisibleHosts,
  getVisibleSidebarHostIdSet,
  mayDrawHostSections
} from '../lift/src/shared/sidebar-list/hosts/host-filtering'
import { getEmptyProjectPlaceholderRepoIds } from '../lift/src/shared/sidebar-list/catalog/empty-project-placeholder-repos'
import { addHostSectionRows } from '../lift/src/shared/sidebar-list/hosts/host-section-rows'
import { deferHostSectionCollapse, scopeHostSectionCollapse } from '../lift/src/shared/sidebar-list/hosts/host-section-collapse'
import { orderHostSectionOptions } from '../lift/src/shared/sidebar-list/hosts/host-section-order'
import { getLogicalRepoOrderRankById } from '../lift/src/shared/sidebar-list/sections/project-section-order'
import { createHostScopedRepoOf } from '../lift/src/shared/sidebar-list/feed/sidebar-feed-index'
import { indexHiddenProjects } from '../lift/src/shared/project/catalog/hidden-projects'
import { getProjectGroupingSettings } from '../lift/src/shared/project/grouping/project-grouping-settings'
import {
  getLocalExecutionHostLabel,
  getRepoExecutionHostId,
  getSettingsFocusedExecutionHostId
} from '../lift/src/shared/execution-host/execution-host'
import {
  EMPTY_PAIRED_DEVICE_IDS_BY_ENVIRONMENT,
  filterFolderWorkspacesFromOtherDevices
} from '../lift/src/shared/workspace-view/workspace-creator-visibility'
import { getWorktreeHostIdentity } from '../lift/src/shared/worktree/host-qualified-identity'
import { applyManualRepoOrder, normalizeManualRepoOrder } from '../lift/src/shared/repository/manual-repo-order'
import { normalizeWorkspaceStatuses } from '../lift/src/shared/workspace/status/workspace-statuses'
import { sanitizePersistedRepoIds } from '../lift/src/renderer/src/store/slices/ui/ui-slice-hydration-sanitizers'
import { hydrateWorkspaceFilters } from '../lift/src/renderer/src/store/slices/ui/ui-slice-hydration-workspace-filters'
import { getIndexedRepoMap } from '../lift/src/renderer/src/store/repos/repository-catalog-index'
import {
  getIndexedAllWorktrees,
  getIndexedWorktreeMap
} from '../lift/src/renderer/src/store/slices/worktrees/listing/worktree-catalog-index'
import {
  selectDetectedWorktreesByRepo,
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '../lift/src/renderer/src/store/workspaces/catalog/workspace-record-fields'
import { getProjectHostSetupProjectionFromState } from '../lift/src/renderer/src/store/projects/project-host-setup-selector'
import {
  NO_ACTIVITY_STAMPS,
  withWorkspaceActivityStamps
} from '../lift/src/renderer/src/store/slices/worktrees/session/workspace-activity-stamps'
import { selectSidebarFilterState } from '../lift/src/renderer/src/components/sidebar/worktree-list/controls/sidebar-filter-actions'
import { computeVisibleWorktrees } from '../lift/src/renderer/src/components/sidebar/worktree-list/listing/compute-visible-worktrees'
import {
  buildImportedWorktreesCardCandidates,
  getExternalWorktreeNoticeFilterRepoIds
} from '../lift/src/renderer/src/components/sidebar/worktree-list/listing/imported-worktrees-card-candidates'
import { buildNewExternalWorktreesInboxCandidates } from '../lift/src/renderer/src/components/sidebar/worktree-list/listing/new-external-worktrees-inbox-candidates'
import { createSidebarPRGroupReader } from '../lift/src/renderer/src/components/sidebar/worktree-list/grouping/pr-group-key'
import { EMPTY_FACTS, type EmptyFact } from './empty-facts'

/** The answers of the shipped reads, unwrapped. Every one is a read; none writes. */
export type OrcaReads = {
  /** status.get */
  status: { appVersion?: string }
  /** repo.list .repos */
  repos: Repo[]
  /** project.list .projects */
  projects: Project[]
  /** projectHostSetup.list .setups */
  projectHostSetups: ProjectHostSetup[]
  /** projectGroup.list .groups */
  projectGroups: ProjectGroup[]
  /** folderWorkspace.list .folderWorkspaces */
  folderWorkspaces: FolderWorkspace[]
  /** worktree.list .worktrees */
  worktrees: Worktree[]
  /** worktree.lineageList .lineage */
  lineage: Record<string, WorktreeLineage>
  /** worktree.detectedList { repo, acceptRepoCatalogKind: true }, per repo id */
  detectedByRepo: Record<string, DetectedWorktreeListResult>
  /** ui.get .ui (pairing-local fields left out by Orca) */
  ui: Partial<PersistedUIState>
  /** settings.get .settings */
  settings: GlobalSettings
  /** bots.list, bots.groups.list .groups and each bot's bots.chatTree (bots-view.ts); absent when not read. */
  bots?: BotReads
}

export type OrganizedSidebar = {
  /** What Orca's window draws: rows with host sections applied (use-section-rows.ts:264-295). */
  sectionRows: HostSectionRow[]
  /** The planner's rows before host sections (use-section-rows.ts:244-247). */
  rows: Row[]
  /** The grouping the planner drew (the window's groupBy, ui-slice-hydration-actions.ts:99). */
  groupBy: WorktreeGroupBy
  visibleWorktrees: Worktree[]
  orca: {
    /** The release the copy in lift/ came from. */
    copiedFrom: string
    /** The running Orca's version (status.get). Different is reported, never refused. */
    running: string | null
    same: boolean
  }
  emptyFacts: readonly EmptyFact[]
  /** "Hide sleeping" is on in ui.get, but who sleeps is an empty fact: that one filter is not applied. */
  sleepingFilter: 'off' | 'applied' | 'not-applied'
}

const EMPTY_SET: ReadonlySet<string> = new Set()

/** Window facts Orca's list reads that the eleven reads do not carry, rebuilt from other shipped reads by the caller
 *  (sidebar-view.ts). Without them the reader keeps its plain behaviour: sleeping not applied, no bot listings. */
export type WindowFacts = {
  /** use-visible-worktrees.ts:117-154, the sleeping inputs, by worktree id. */
  tabsByWorktree: Record<string, { id: string }[]>
  browserTabsByWorktree: Record<string, { id: string }[]>
  worktreeIdsWithLivePty: ReadonlySet<string>
  worktreeIdsWithLiveAgent: ReadonlySet<string>
  worktreeIdsWithStructuredChat: ReadonlySet<string>
  /** use-visible-worktrees.ts:105 useBotListedWorktreeIdentities. */
  botListedWorktreeIdentities: ReadonlySet<string>
}

export function organize(reads: OrcaReads, window?: WindowFacts): OrganizedSidebar {
  // ── 1. Translation: the reads into the window's store, as its hydration puts them ──
  const ui = reads.ui as PersistedUIState
  // ui-slice-hydration-actions.ts:80-81
  const manualRepoOrder = normalizeManualRepoOrder(ui.manualRepoOrder)
  const orderedRepos = applyManualRepoOrder(reads.repos, manualRepoOrder)
  // ui-slice-hydration-actions.ts:82-87 (no WSL-moved projects: empty fact)
  const validRepoIds = new Set(reads.repos.map((repo) => repo.id))
  // ui-slice-hydration-actions.ts:89-90
  const persistedFilterRepoIds = sanitizePersistedRepoIds(ui.filterRepoIds)
  const persistedAgentsFilterRepoIds = sanitizePersistedRepoIds(ui.agentsFilterRepoIds)
  // ui-slice-hydration-actions.ts:135-142; the second argument holds agent-view fields this list never reads.
  const filters = hydrateWorkspaceFilters(
    ui,
    { agentsVisibleHostIds: null, agentsFilterRepoIds: [], botsVisibleHostIds: null },
    validRepoIds,
    { persistedFilterRepoIds, persistedAgentsFilterRepoIds },
    manualRepoOrder,
    orderedRepos
  )
  // worktree-slice-contract.ts: worktreesByRepo is git worktrees per repo id, in listing order.
  const worktreesByRepo: Record<string, Worktree[]> = {}
  for (const worktree of reads.worktrees) {
    ;(worktreesByRepo[worktree.repoId] ??= []).push(worktree)
  }
  const state = {
    migrationUnsupportedByPtyId: {}, // no read serves the window's migration-unsupported panes (empty fact)
    unifiedTabsByWorktree: {}, // the window's tabs: the planner reads none
    ...filters,
    // ui-slice-hydration-actions.ts:99, 129, 132, 143, 156
    sortBy: ui.sortBy as WorkspaceSortBy,
    groupBy: (ui.groupBy as string) === 'parent' ? 'repo' : ui.groupBy,
    projectOrderBy: ui.projectOrderBy,
    collapsedGroups: new Set(ui.collapsedGroups ?? []),
    workspaceStatuses: normalizeWorkspaceStatuses(ui.workspaceStatuses),
    worktreesByRepo,
    folderWorkspaces: reads.folderWorkspaces,
    detectedWorktreesByRepo: reads.detectedByRepo,
    projectGroups: reads.projectGroups,
    projects: reads.projects,
    projectHostSetups: reads.projectHostSetups,
    settings: reads.settings,
    // local-worktree-lineage-refresh.ts:129
    worktreeLineageById: reads.lineage,
    // worktree-slice-initial-state.ts:55 (window activity stamps: empty fact)
    worktreeActivityStamps: NO_ACTIVITY_STAMPS,
    folderActivityStamps: NO_ACTIVITY_STAMPS,
    // create-settings-slice.ts:183; only paired hosts fill it
    worktreeVisibilityDefaultsByHost: {}
  }

  // ── 2. WorktreeList.tsx (the list's inputs) ──
  const repoMap = getIndexedRepoMap(state.repos) // :120, use-repository-catalog.ts:11
  const worktreeMap = getIndexedWorktreeMap(selectWorktreesByRepo(state)) // :121, use-worktree-catalog.ts:19
  const repos = state.repos // :122
  const worktreeLineageById = state.worktreeLineageById // :123
  const detectedWorktreesByRepo = selectDetectedWorktreesByRepo(state) // :127
  const groupBy = state.groupBy // :132
  // :133 useWorkspaceBoardStatuses: with no paired host's columns (empty fact), selectWorkspaceBoardStatuses
  // returns the local list (host-workspace-status-columns.ts:99-111).
  const boardStatuses = state.workspaceStatuses
  const sortBy = state.sortBy // :134
  const projectOrderBy = state.projectOrderBy // :135
  const collapsedGroups = state.collapsedGroups // :145
  const projectGroups = state.projectGroups ?? [] // :146
  const folderWorkspaces = selectFolderWorkspaces(state) // :147
  const settings = state.settings // :148
  const prCache = null // :150-152 (PR group: empty fact)
  const pinnedDisplayPolicy = getPinnedWorktreeDisplayPolicy(settings) // :153
  const defaultHostId = getSettingsFocusedExecutionHostId(settings) // :154
  const projectHostSetupProjection = getProjectHostSetupProjectionFromState(state) // :155
  const groupingSettings = getProjectGroupingSettings(settings) // :156
  const projectGrouping = {
    projects: projectHostSetupProjection.projects,
    projectHostSetups: projectHostSetupProjection.setups,
    groupingSettings
  } // :157-164
  const agentSendTargetWorktreeId: string | null = null // :166 (agent send target: empty fact)
  const filterState = selectSidebarFilterState(state) // :168-169, use-filters.ts:133

  // ── 3. use-window-list-model.ts:55-58, the settled sort (use-sort-order.ts:34-154) ──
  // useOrderHeldWhileEngaged only holds the order while a pointer is on the list: nothing to hold here.
  const sortRepoMap = sortBy === 'repo' ? repoMap : new Map<string, Repo>() // use-sort-order.ts:40
  const ranking = rankWorktreesForSort({
    worktrees: withWorkspaceActivityStamps(
      getIndexedAllWorktrees(selectWorktreesByRepo(state)).filter((worktree) => !worktree.isArchived),
      state
    ),
    sortBy,
    latched: false, // :46 a list that has not yet seen a live signal
    repoMap: sortRepoMap,
    now: Date.now(), // :79
    sources: NO_LIVE_SMART_SORT_SOURCES // :80-94 (live Smart attention: empty fact)
  }) // :68-95
  const sortedIds = ranking.sorted.map(getWorktreeHostIdentity) // :98

  // ── 4. use-window-list-model.ts:55-73, useVisibleSidebarWorktrees (use-visible-worktrees.ts:69-259) ──
  const {
    filterRepoIds,
    hideDefaultBranchWorkspace,
    hideAutomationGeneratedWorkspaces,
    hideCliCreatedWorkspaces,
    hideDetachedHeadWorkspaces,
    hideWorkspacesFromOtherDevices,
    alwaysShowDefaultBranchWorkspace,
    visibleWorkspaceHostIds,
    workspaceHostScope
  } = filterState // :91-103; :104 hidePoppedOutWorkspaces holds only with canHidePoppedOut(), false here
  // Sleeping is an empty fact: with "Hide sleeping" on, Orca would read every workspace as asleep. Not applied.
  const sleepingFilter = filterState.showSleepingWorkspaces ? 'off' : window ? 'applied' : 'not-applied'
  const botListedWorktreeIdentities = window?.botListedWorktreeIdentities ?? EMPTY_SET // :106 (bot listings: empty fact without window facts)
  // :118-165: with sleeping workspaces shown, Orca reads no activity map (needsActivityMaps).
  const sleeping = window && !filterState.showSleepingWorkspaces ? window : null
  const pairedDeviceIdsByEnvironment = EMPTY_PAIRED_DEVICE_IDS_BY_ENVIRONMENT // :111-115 (paired devices: empty fact)
  const lineageParentIdentities = undefined // :116 (cross-store and folder lineage parents: not carried)
  const hiddenProjects = indexHiddenProjects(repos, defaultHostId) // :167-170
  const preserveLineageParentOrder = sortBy === 'manual' // :171
  // :172-254 the tracker's full path (incremental-visible-worktrees.ts:212-223). withoutHiddenVmWorktrees returns its
  // input when no VM create is in progress (vm-create-hidden-checkouts.ts:135-137), as here (hidden VM checkouts: empty fact).
  const visibleWorktrees = computeVisibleWorktrees(worktreesByRepo, sortedIds, {
    filterRepoIds,
    showSleepingWorkspaces: sleeping ? false : true,
    tabsByWorktree: sleeping?.tabsByWorktree ?? null,
    ptyIdsByTabId: null,
    worktreeIdsWithLivePty: sleeping?.worktreeIdsWithLivePty,
    browserTabsByWorktree: sleeping?.browserTabsByWorktree ?? null,
    worktreeIdsWithStructuredChat: sleeping?.worktreeIdsWithStructuredChat,
    worktreeIdsWithLiveAgent: sleeping?.worktreeIdsWithLiveAgent ?? EMPTY_SET,
    sleepingSweepExemptWorktreeIds: undefined,
    botListedWorktreeIdentities,
    hideDefaultBranchWorkspace,
    hideAutomationGeneratedWorkspaces,
    hideCliCreatedWorkspaces,
    hideDetachedHeadWorkspaces,
    hideWorkspacesFromOtherDevices,
    pairedDeviceIdsByEnvironment,
    alwaysShowDefaultBranchWorkspace,
    repoMap,
    hiddenProjects,
    workspaceHostScope,
    visibleWorkspaceHostIds,
    defaultHostId,
    worktreeLineageById,
    lineageParentIdentities,
    preserveLineageParentOrder,
    sortedByHostIdentity: true,
    forcedVisibleWorktreeIds: agentSendTargetWorktreeId ? [agentSendTargetWorktreeId] : undefined // :209-211
  })

  // ── 5. use-window-list-model.ts:108-116, useSidebarHostVisibleScope (use-host-visible-scope.ts:28-112) ──
  // :45 hidePoppedOutWorkspaces holds only with canHidePoppedOut(), false outside Orca's windows
  // (window-ownership-identity.ts:62-72), so withoutPoppedOutRepos (:60-66) and withoutPoppedOutFolderWorkspaces
  // (:92-97) return their input.
  const visibleHostIdSet = getVisibleSidebarHostIdSet(visibleWorkspaceHostIds, workspaceHostScope) // :48-51
  const visibleReposForRows = !visibleHostIdSet
    ? repos
    : repos.filter((repo) => {
        const hostId =
          repo.connectionId || repo.executionHostId ? getRepoExecutionHostId(repo) : defaultHostId
        return visibleHostIdSet.has(hostId)
      }) // :52-59
  const visibleProjectGroupsForRows = filterProjectGroupsForVisibleHosts(
    projectGroups,
    visibleHostIdSet,
    defaultHostId
  ) // :75-78
  const hostVisibleWorkspaces = filterFolderWorkspacesForVisibleHosts(
    withoutBotListedFolderWorkspaces(folderWorkspaces, botListedWorktreeIdentities),
    projectGroups,
    visibleHostIdSet,
    defaultHostId
  ) // :80-85
  const visibleFolderWorkspacesForRows = !hideWorkspacesFromOtherDevices
    ? hostVisibleWorkspaces
    : filterFolderWorkspacesFromOtherDevices(hostVisibleWorkspaces, pairedDeviceIdsByEnvironment) // :86-91

  // ── 6. use-window-list-model.ts:119-124, useSidebarExternalWorktreeCards (use-external-worktree-cards.ts:28-100) ──
  const noticeFilterRepoIds = getExternalWorktreeNoticeFilterRepoIds(filterRepoIds, repos) // :35-38
  const visibilityDefaultsByHost = state.worktreeVisibilityDefaultsByHost // :41
  const importedWorktreesByRepo = buildImportedWorktreesCardCandidates({
    repos: visibleReposForRows,
    detectedWorktreesByRepo,
    filterRepoIds: noticeFilterRepoIds,
    forceVisibleRepoIds: EMPTY_SET, // :52 no card action taken in this window
    settings,
    visibilityDefaultsByHost
  }) // :51-74
  const newExternalWorktreesInboxByRepo = buildNewExternalWorktreesInboxCandidates({
    repos: visibleReposForRows,
    detectedWorktreesByRepo,
    filterRepoIds: noticeFilterRepoIds,
    settings,
    visibilityDefaultsByHost
  }) // :83-91

  // ── 7. use-window-list-model.ts:132-158, useSidebarSectionRows (use-section-rows.ts:105-308) ──
  const workspaceHostOrder = state.workspaceHostOrder // :108 (host section order: empty fact, hydrated default)
  const allRepoIds = repos.map((r) => r.id) // :112
  const repoOrder = getLogicalRepoOrderRankById(allRepoIds) // :113
  const placeholderRepoIds = getEmptyProjectPlaceholderRepoIds({
    groupBy,
    repos: visibleReposForRows,
    worktreesByRepo: selectWorktreesByRepo(state),
    visibleWorktrees,
    filterRepoIds,
    hiddenProjects: indexHiddenProjects(repos, defaultHostId),
    pendingVmRepoIds: EMPTY_SET // hidden VM checkouts: empty fact
  }) // :114-121, use-empty-project-placeholders.ts:28-38
  const pendingCreations: [] = [] // :124-130 (pending creations: empty fact)
  const hostOptions: [] = [] // :131-140 (host labels: empty fact)
  const hostLabelById = new Map<string, string>() // :141, createSidebarHostLabelsSelector over no hosts (sidebar-host-options.ts:273-282)
  const hostScopedGroups = workspaceHostScope !== 'all' || visibleWorkspaceHostIds !== null // :143-144
  const repoOfWorktree = createHostScopedRepoOf(repos, repoMap) // :146
  const prCacheForPlan = groupBy === 'pr-status' ? prCache : null // :148
  const workspaceStatusesForPlan = groupBy === 'workspace-status' ? boardStatuses : [] // :149-150
  const rowPlan = planSidebarRows({
    groupBy,
    sortBy,
    worktrees: visibleWorktrees,
    repoMap,
    repos,
    repoOfWorktree,
    prGroupOf: createSidebarPRGroupReader(repoMap, prCacheForPlan),
    repoOrder,
    workspaceStatuses: workspaceStatusesForPlan,
    projectOrderBy,
    lineageById: worktreeLineageById,
    lineageParentIdentities,
    worktreeMap,
    nestLineage: true,
    projectGroups: visibleProjectGroupsForRows,
    placeholderRepoIds,
    importedWorktreesByRepo,
    newExternalWorktreesInboxByRepo,
    pendingCreations,
    projectGrouping,
    folderWorkspaces: visibleFolderWorkspacesForRows,
    hostLabelById,
    defaultHostId,
    pinnedDisplayPolicy,
    filterRepoIds,
    hiddenProjects: indexHiddenProjects(repos, defaultHostId)
  }) // :151-182
  // :211-230 useEffectiveCollapsedGroups: with no send target it returns collapsedGroups (use-collapsed-groups.ts:60-62)
  const effectiveCollapsedGroups = collapsedGroups
  const hostSectionsMayDraw = mayDrawHostSections({
    hostOptions,
    workspaceHostScope,
    visibleWorkspaceHostIds
  }) // :232-236
  const rowCollapsedGroups = hostScopedGroups
    ? deferHostSectionCollapse(effectiveCollapsedGroups, hostSectionsMayDraw)
    : effectiveCollapsedGroups // :237-243
  const rows = rowPlan.render(rowCollapsedGroups) // :244-247
  const orderedHostOptions = orderHostSectionOptions(hostOptions, workspaceHostOrder) // :248-251
  const hostDragActive = false // :252 its initial state
  const sectioned = addHostSectionRows({
    rows,
    hostOptions: orderedHostOptions,
    workspaceHostScope,
    visibleWorkspaceHostIds,
    defaultHostId,
    localHostLabel: getLocalExecutionHostLabel(),
    collapsedHostKeys: effectiveCollapsedGroups,
    forceCollapseHosts: hostDragActive,
    preferProjectGrouping: true,
    getProjectGroupHostIds: rowPlan.getProjectGroupHostIds
  }) // :265-277
  const sectionRows = hostScopedGroups
    ? scopeHostSectionCollapse({ rows: sectioned, plannedRows: rows, collapsedGroups: effectiveCollapsedGroups })
    : sectioned // :278-284

  const running = typeof reads.status?.appVersion === 'string' ? reads.status.appVersion : null
  return {
    sectionRows,
    rows,
    groupBy,
    visibleWorktrees,
    orca: { copiedFrom: pin.orca.version, running, same: running === pin.orca.version },
    emptyFacts: EMPTY_FACTS,
    sleepingFilter
  }
}
