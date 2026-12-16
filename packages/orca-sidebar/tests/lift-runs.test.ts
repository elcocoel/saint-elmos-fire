// The copied organizer loads and runs under Fire's toolchain: every runtime import resolves inside lift/.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { planSidebarRows, type SidebarRowPlanInputs } from '../lift/src/shared/sidebar-list/sidebar-row-plan'
import { rankWorktreesForSort, NO_LIVE_SMART_SORT_SOURCES } from '../lift/src/shared/sidebar-list/sorting/smart-sort'

test('the planner plans an empty list', () => {
  const inputs: SidebarRowPlanInputs = {
    groupBy: 'repo',
    sortBy: 'manual',
    worktrees: [],
    repoMap: new Map(),
    repos: [],
    prGroupOf: () => {
      throw new Error('no rows to group')
    },
    workspaceStatuses: [],
    projectOrderBy: 'manual',
    lineageById: {},
    worktreeMap: new Map(),
    nestLineage: true,
    projectGroups: [],
    placeholderRepoIds: new Set(),
    importedWorktreesByRepo: new Map(),
    newExternalWorktreesInboxByRepo: new Map(),
    pendingCreations: [],
    folderWorkspaces: [],
    defaultHostId: 'local',
    pinnedDisplayPolicy: 'single-location',
    filterRepoIds: []
  }
  const plan = planSidebarRows(inputs)
  assert.deepEqual(plan.render(new Set()), [])
})

test('the sort ranks an empty list', () => {
  const ranking = rankWorktreesForSort({
    worktrees: [],
    sortBy: 'smart',
    latched: false,
    repoMap: new Map(),
    now: 0,
    sources: NO_LIVE_SMART_SORT_SOURCES
  })
  assert.deepEqual(ranking.sorted, [])
})
