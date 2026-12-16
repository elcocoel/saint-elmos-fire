// Orca's Workspace options menu as plain data, and what each choice in it writes.
//
// Which options show, in which section, with which choices and labels: Orca's own table (workspace-view-options.ts,
// getShownWorkspaceViewSections), fed the context Orca's desktop menu feeds it (workspace-options-menu-items.tsx:236-
// 244). What each choice writes: the patch Orca's own setter sends (ui-slice-preference-actions.ts, worktree-card-
// option-items.tsx, save-worktree-card-style.ts), split by where Orca keeps the field: `ui` goes to ui.set, `settings` to
// settings.update, and `local` (Orca's pairing-local fields, which ui.set drops for every paired client) stays in
// Fire's own copy, as Orca's web client keeps its own. Nothing here writes; the page sends the patch.
import type { Repo } from '../lift/src/shared/repository/repo-types'
import type { PersistedUIState } from '../lift/src/shared/orca-profiles/persisted-ui-state-types'
import type { GlobalSettings } from '../lift/src/shared/settings/global-settings-types'
import type { WorktreeCardProperty } from '../lift/src/shared/ui-chrome/ui-chrome-types'
import {
  WORKSPACE_AGENT_ACTIVITY_LAYOUT_CHOICES,
  WORKSPACE_CARD_DISPLAY_CHOICES,
  WORKSPACE_CARD_LAYOUT_CHOICES,
  WORKSPACE_CARD_PROPERTY_CHOICES,
  WORKSPACE_GROUP_BY_CHOICES,
  WORKSPACE_PROJECT_ORDER_CHOICES,
  WORKSPACE_SORT_BY_CHOICES,
  getShownWorkspaceViewSections,
  getWorkspaceCardPropertiesValue,
  type WorkspaceViewOptionKey,
  type WorkspaceViewSection
} from '../lift/src/shared/workspace-view/workspace-view-options'
import { summarizeActiveWorkspaceFilters } from '../lift/src/shared/workspace-view/workspace-row-filters'
import { isRepoHidden, userManagedRepos, withoutHiddenRepos } from '../lift/src/shared/project/catalog/hidden-projects'
import { sidebarWorkspaceRowFilters } from '../lift/src/renderer/src/components/sidebar/worktree-list/controls/sidebar-filter-actions'
import { sanitizePersistedRepoIds } from '../lift/src/renderer/src/store/slices/ui/ui-slice-hydration-sanitizers'
import { hydrateWorkspaceFilters } from '../lift/src/renderer/src/store/slices/ui/ui-slice-hydration-workspace-filters'
import { applyManualRepoOrder, normalizeManualRepoOrder } from '../lift/src/shared/repository/manual-repo-order'
import {
  WORKTREE_CARD_STYLES,
  isWorktreeCardStyleInSettings,
  selectDrawnWorktreeCardStyle,
  selectSavedWorktreeCardStyle,
  worktreeCardStyleSettingsPatch,
  type WorktreeCardStyle
} from '../lift/src/renderer/src/store/appearance/worktree-card-style'
import { selectWorktreeCardIdentityScope } from '../lift/src/renderer/src/components/sidebar/workspace-card/template/worktree-card-identity-scope'
import { getWorktreeCardModeUpdates, normalizeWorktreeCardProperties } from '../lift/src/shared/worktree/row-display/card-properties'
import { normalizeAgentActivityDisplayMode } from '../lift/src/shared/agent-status/presentation/agent-activity-display-mode'
import { getDefaultUIState } from '../lift/src/shared/orca-profiles/constants'
import type { OrcaReads } from './organize'
import type { WorkspaceOptionChoice, WorkspaceOptionItem, WorkspaceOptionsMenu, WorkspaceOptionWrite } from './panel-types'

// use-worktree-card-style-labels.ts:7-9
const CARD_STYLE_LABELS: Record<WorktreeCardStyle, string> = { classic: 'Classic', v1: 'PR focused', v2: 'Minimal' }

// workspace-options-menu-items.tsx:189-208 (SectionHeading): 'arrange' draws no heading.
const SECTION_HEADINGS: Record<WorkspaceViewSection, string | null> = {
  show: 'Selection', group: 'Group by', arrange: null, filters: 'Filters'
}

// workspace-filter-option-row.tsx:42-121 (FILTER_ROWS labels; the exemption row is drawn indented).
const FILTER_LABELS = {
  hideSleepingWorkspaces: 'Hide sleeping',
  alwaysShowDefaultBranchWorkspace: 'Except default branch',
  hideDefaultBranchWorkspace: 'Hide default branch',
  hideAutomationGeneratedWorkspaces: 'Hide automation-created',
  hideCliCreatedWorkspaces: 'Hide CLI-created',
  hideWorkspacesFromOtherDevices: 'Hide other-client workspaces',
  hideDetachedHeadWorkspaces: 'Hide detached HEAD'
} as const
type FilterKey = keyof typeof FILTER_LABELS

const choices = (list: readonly { id: string; label: string; description?: string }[]): WorkspaceOptionChoice[] =>
  list.map(({ id, label, description }) => ({ id, label, ...(description ? { description } : {}) }))

/** The window's view of the reads, as its hydration puts them (organize.ts does the same for the list). */
function windowState(reads: OrcaReads, ui: Partial<PersistedUIState>) {
  const manualRepoOrder = normalizeManualRepoOrder(ui.manualRepoOrder)
  const filters = hydrateWorkspaceFilters(
    ui as PersistedUIState,
    { agentsVisibleHostIds: null, agentsFilterRepoIds: [], botsVisibleHostIds: null },
    new Set(reads.repos.map((repo) => repo.id)),
    { persistedFilterRepoIds: sanitizePersistedRepoIds(ui.filterRepoIds), persistedAgentsFilterRepoIds: [] },
    manualRepoOrder,
    applyManualRepoOrder(reads.repos, manualRepoOrder)
  )
  const defaults = getDefaultUIState()
  return {
    ...filters,
    groupBy: ((ui.groupBy as string) === 'parent' ? 'repo' : ui.groupBy ?? defaults.groupBy) as PersistedUIState['groupBy'],
    sortBy: ui.sortBy ?? defaults.sortBy,
    projectOrderBy: ui.projectOrderBy ?? defaults.projectOrderBy,
    // ui-slice-preference-actions.ts:203 and hydration: absent properties read as Orca's defaults, normalized.
    worktreeCardProperties: normalizeWorktreeCardProperties(ui.worktreeCardProperties),
    agentActivityDisplayMode: normalizeAgentActivityDisplayMode(ui.agentActivityDisplayMode),
    showAgentModels: ui.showAgentModels === true,
    hideBotCreatedWorkspaces: (ui.hideBotCreatedWorkspaces ?? defaults.hideBotCreatedWorkspaces) !== false
  }
}

/** Orca's Workspace options menu for these reads. `ui` is Orca's served view with Fire's copy of the pairing-local
 *  fields over it, as the panel plans with. Hosts never shows: Fire knows no host but this machine's
 *  (shouldShowHostScopeControls is false with one host). */
export function workspaceOptions(reads: OrcaReads, ui: Partial<PersistedUIState>): WorkspaceOptionsMenu {
  const state = windowState(reads, ui)
  const settings = reads.settings as Partial<GlobalSettings> | null
  const userRepos = userManagedRepos(reads.repos)
  // Drawn style: Fire has no card-style intro preview, so the drawn style is the saved one (worktree-card-style.ts:30).
  const drawn = selectDrawnWorktreeCardStyle({ settings, worktreeCardsIntroChoice: null } as never)
  const filters = sidebarWorkspaceRowFilters(state)
  // use-workspace-options-filter-badge.ts:12-55; Fire reads Orca's main window, so it is neither project-scoped (:17)
  // nor counts Hide popped-out (:47, canHidePoppedOut is false outside Orca's windows).
  const filterRepos = state.filterRepoIds.length > 0 ? reads.repos : []
  const listed = filterRepos.filter((repo) => !isRepoHidden(repo)).map((repo) => repo.id)
  const hidden = new Set(filterRepos.filter((repo) => isRepoHidden(repo)).map((repo) => repo.id))
  for (const id of listed) hidden.delete(id)
  const badge = summarizeActiveWorkspaceFilters(filters, listed, (id) => hidden.has(id))
  const sections = getShownWorkspaceViewSections({
    groupBy: state.groupBy,
    hideSleepingWorkspaces: !state.showSleepingWorkspaces,
    hideWorkspacesFromOtherDevices: state.hideWorkspacesFromOtherDevices,
    newCardStyle: drawn !== 'classic',
    hasRemoteHosts: false,
    projectCount: userRepos.length,
    // Fire knows no paired runtime environment (the window's runtimeEnvironments, hydrated empty).
    mayHaveServerHosts: false
  })
  const showCardStyle = isWorktreeCardStyleInSettings(settings)
  const savedStyle = selectSavedWorktreeCardStyle(settings)
  const out: WorkspaceOptionsMenu['sections'][number][] = []
  for (const { section, options } of sections) {
    const items: WorkspaceOptionItem[] = []
    for (const option of options) {
      if (showCardStyle && (option.key === 'cardLayout' || option.key === 'cardDisplay')) {
        items.push({ kind: 'choice', key: 'cardStyle', label: 'Card style', value: savedStyle,
          valueLabel: CARD_STYLE_LABELS[savedStyle],
          choices: WORKTREE_CARD_STYLES.map((style) => ({ id: style, label: CARD_STYLE_LABELS[style] })) })
      }
      const item = optionItem(option.key, option.label, reads, state, settings, drawn, userRepos)
      if (item) items.push(item)
    }
    // workspace-options-menu-items.tsx:289-295, HideBotCreatedFilterRow.tsx: kept while off so it can be undone. Its
    // HidePoppedOutWorkspacesFilterRow draws nothing outside Orca's windows (workspace-filter-option-row.tsx:145-151).
    if (section === 'filters') {
      const hasBots = (settings as { botsEnabled?: boolean } | null)?.botsEnabled !== false
        && (reads.bots?.listing?.bots?.length ?? 0) > 0
      if (hasBots || !state.hideBotCreatedWorkspaces) {
        items.push({ kind: 'toggle', key: 'hideBotCreatedWorkspaces', label: 'Hide bot workspaces',
          checked: state.hideBotCreatedWorkspaces, indented: false })
      }
    }
    out.push({ section, heading: SECTION_HEADINGS[section], items })
  }
  // SidebarWorkspaceOptionsMenu.tsx:39-63
  const count = badge.activeFilterCount
  const label = count > 0 ? `Workspace options (${count} filter${count === 1 ? '' : 's'} active)` : 'Workspace options'
  return { label, activeFilterCount: count, clearProjectFilter: badge.showClearProjectFilter, sections: out }
}

function optionItem(
  key: WorkspaceViewOptionKey,
  label: string,
  reads: OrcaReads,
  state: ReturnType<typeof windowState>,
  settings: Partial<GlobalSettings> | null,
  drawn: WorktreeCardStyle,
  userRepos: readonly Repo[]
): WorkspaceOptionItem | null {
  switch (key) {
    case 'hosts':
      return null
    case 'projects': {
      // SidebarRepositoryFilterSection.tsx:51-83: the picker lists the shown projects; the count ignores removed ids.
      const repos = withoutHiddenRepos(userRepos)
      const selected = repos.filter((repo) => state.filterRepoIds.includes(repo.id))
      const valueLabel = selected.length === 0 ? 'All projects'
        : selected.length === 1 ? selected[0].displayName : `${selected.length} projects`
      return { kind: 'projects', key, label, valueLabel,
        projects: repos.map((repo) => ({ id: repo.id, name: repo.displayName, checked: selected.includes(repo) })) }
    }
    case 'groupBy':
      return { kind: 'choice', key, label, value: state.groupBy, valueLabel: labelOf(WORKSPACE_GROUP_BY_CHOICES, state.groupBy),
        choices: choices(WORKSPACE_GROUP_BY_CHOICES) }
    case 'sortBy':
      return { kind: 'choice', key, label, value: state.sortBy, valueLabel: labelOf(WORKSPACE_SORT_BY_CHOICES, state.sortBy),
        choices: choices(WORKSPACE_SORT_BY_CHOICES) }
    case 'projectOrderBy':
      return { kind: 'choice', key, label, value: state.projectOrderBy,
        valueLabel: labelOf(WORKSPACE_PROJECT_ORDER_CHOICES, state.projectOrderBy), choices: choices(WORKSPACE_PROJECT_ORDER_CHOICES) }
    case 'cardLayout': {
      // worktree-card-option-items.tsx:121-128
      const value = settings?.compactWorktreeCards === true ? 'compact' : 'detailed'
      return { kind: 'choice', key, label, value, valueLabel: labelOf(WORKSPACE_CARD_LAYOUT_CHOICES, value),
        choices: choices(WORKSPACE_CARD_LAYOUT_CHOICES) }
    }
    case 'cardProperties': {
      // worktree-card-option-items.tsx:156-215
      const value = getWorkspaceCardPropertiesValue(state.worktreeCardProperties, settings?.compactWorktreeCards === true)
      return { kind: 'properties', key, label, valueLabel: value === null ? null : value === 'hover' ? 'Hover' : String(value),
        detailsRow: null,
        properties: WORKSPACE_CARD_PROPERTY_CHOICES.map(({ id, label }) =>
          ({ id, label, checked: state.worktreeCardProperties.includes(id) })),
        agentModel: state.showAgentModels,
        activityLayout: { value: state.agentActivityDisplayMode, choices: choices(WORKSPACE_AGENT_ACTIVITY_LAYOUT_CHOICES) } }
    }
    case 'cardDisplay': {
      // worktree-card-option-items.tsx:56-108; sidebar-workspace-option-items.ts:144-186 (the branch row's words).
      const scope = selectWorktreeCardIdentityScope({ repos: reads.repos, projectGroups: reads.projectGroups,
        folderWorkspaces: reads.folderWorkspaces } as never)
      const isV1 = drawn === 'v1'
      const branch = scope === 'folder' ? 'Folder path' : scope === 'both' ? 'Branch / folder path' : 'Branch name'
      return { kind: 'properties', key, label, valueLabel: null,
        detailsRow: isV1 ? settings?.worktreeCardDetailsRow !== false : null,
        properties: WORKSPACE_CARD_DISPLAY_CHOICES.filter((choice) => !isV1 || choice.id !== 'pr').map(({ id, label }) =>
          ({ id, label: id === 'branch' ? branch : label, checked: state.worktreeCardProperties.includes(id) })),
        agentModel: state.showAgentModels,
        activityLayout: null }
    }
    default: {
      const filter = key as FilterKey
      return { kind: 'toggle', key, label: FILTER_LABELS[filter],
        checked: filter === 'hideSleepingWorkspaces' ? !state.showSleepingWorkspaces : state[filter] === true,
        indented: filter === 'alwaysShowDefaultBranchWorkspace' }
    }
  }
}

function labelOf(list: readonly { id: string; label: string }[], id: string): string {
  return list.find((choice) => choice.id === id)?.label ?? id
}

const UI_TOGGLES = new Set<string>(['hideSleepingWorkspaces', 'alwaysShowDefaultBranchWorkspace', 'hideDefaultBranchWorkspace',
  'hideAutomationGeneratedWorkspaces', 'hideCliCreatedWorkspaces', 'hideDetachedHeadWorkspaces'])

/** What a choice writes, as Orca's own setter writes it. `value` is the choice's id, a toggle's checked state, a
 *  project list, or for a card property `{ id, checked }`. Throws for a key this menu does not offer. */
export function workspaceOptionWrite(
  reads: OrcaReads,
  ui: Partial<PersistedUIState>,
  key: string,
  value: unknown
): WorkspaceOptionWrite {
  const state = windowState(reads, ui)
  switch (key) {
    case 'groupBy':
      // ui-slice-preference-actions.ts:58-62: a new grouping opens every group.
      return { ui: { groupBy: value, collapsedGroups: [] } }
    case 'sortBy':
    case 'projectOrderBy':
      return { ui: { [key]: value } }
    case 'projects':
      return { ui: { filterRepoIds: [...(value as string[])] } }
    case 'clearProjectFilter':
      return { ui: { filterRepoIds: [] } }
    case 'cardStyle':
      // save-worktree-card-style.ts:17-21
      return { settings: worktreeCardStyleSettingsPatch(value as WorktreeCardStyle) }
    case 'cardLayout': {
      // worktree-card-option-items.tsx:140-143, ui-slice-preference-actions.ts:205-220
      const updates = getWorktreeCardModeUpdates(value === 'compact' ? 'Compact' : 'Default')
      return { settings: updates.settings, ui: updates.ui }
    }
    case 'cardProperty': {
      // worktree-card-option-items.tsx:31-42, ui-slice-preference-actions.ts:221-227
      const { id, checked } = value as { id: WorktreeCardProperty; checked: boolean }
      const current = state.worktreeCardProperties
      const next = checked ? [...current, id] : current.filter((candidate) => candidate !== id)
      return { ui: { worktreeCardProperties: normalizeWorktreeCardProperties(next), _worktreeCardModeDefaulted: false } }
    }
    case 'detailsRow':
      return { settings: { worktreeCardDetailsRow: value === true } }
    case 'agentActivityLayout':
      return { ui: { agentActivityDisplayMode: normalizeAgentActivityDisplayMode(value) } }
    case 'agentModel':
      return { local: { showAgentModels: value === true } }
    case 'hideWorkspacesFromOtherDevices':
    case 'hideBotCreatedWorkspaces':
      return { local: { [key]: value === true } }
    default:
      if (UI_TOGGLES.has(key)) return { ui: { [key]: value === true } }
      throw new Error(`Orca's Workspace options have no "${key}".`)
  }
}
