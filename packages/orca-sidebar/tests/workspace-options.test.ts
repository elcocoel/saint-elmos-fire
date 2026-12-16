// Orca's Workspace options menu in Fire: the options Orca's table shows for a profile, in its sections and words, with
// Orca's values; and each choice's write is the patch Orca's own setter sends, split by where Orca keeps the field.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Repo } from '../lift/src/shared/repository/repo-types'
import { workspaceOptions, workspaceOptionWrite } from '../src/workspace-options'
import type { OrcaReads } from '../src/organize'

const repo = (id: string, extra: Partial<Repo> = {}) =>
  ({ id, displayName: id, path: `/scratch/${id}`, kind: 'git', ...extra }) as unknown as Repo
const reads = (settings: Record<string, unknown> = {}, repos = [repo('alpha'), repo('beta')]) =>
  ({ repos, projectGroups: [], folderWorkspaces: [], settings, bots: null } as unknown as OrcaReads)
const keys = (menu: ReturnType<typeof workspaceOptions>) =>
  menu.sections.map((section) => `${section.section}: ${section.items.map((item) => item.key).join(' ')}`)

test("a new profile's menu: Minimal cards (Card display), Project order under Group by Project, the filters", () => {
  const menu = workspaceOptions(reads({ experimentalNewWorktreeCardStyle: true, experimentalWorktreeCardV2: true }), {})
  assert.deepEqual(keys(menu), [
    'show: projects',
    'group: groupBy',
    'arrange: sortBy projectOrderBy cardDisplay',
    'filters: hideSleepingWorkspaces hideDefaultBranchWorkspace hideAutomationGeneratedWorkspaces hideCliCreatedWorkspaces hideDetachedHeadWorkspaces'
  ])
  assert.equal(menu.label, 'Workspace options')
  assert.deepEqual(menu.sections.map((s) => s.heading), ['Selection', 'Group by', null, 'Filters'])
  const groupBy = menu.sections[1].items[0]
  assert.equal(groupBy.kind === 'choice' && groupBy.choices.map((c) => c.label).join(','), 'None,Status,PR,Project')
  const sortBy = menu.sections[2].items[0]
  assert.equal(sortBy.kind === 'choice' && sortBy.value, 'recent')
  assert.equal(sortBy.kind === 'choice' && sortBy.choices.map((c) => c.label).join(','), 'Name,Agent Activity,Recent,Project,Manual')
})

test('classic cards: Card style, Card layout and Show properties; Except default branch only while Hide sleeping is on', () => {
  const ui = { hideSleepingWorkspaces: true, groupBy: 'workspace-status' as const, hideDetachedHeadWorkspaces: true,
    worktreeCardProperties: ['status', 'unread', 'pr'] as never }
  const menu = workspaceOptions(reads({ experimentalNewWorktreeCardStyle: false }), ui)
  assert.deepEqual(keys(menu), [
    'show: projects',
    'group: groupBy',
    'arrange: sortBy cardStyle cardLayout cardProperties',
    'filters: hideSleepingWorkspaces alwaysShowDefaultBranchWorkspace hideDefaultBranchWorkspace hideAutomationGeneratedWorkspaces hideCliCreatedWorkspaces hideDetachedHeadWorkspaces'
  ])
  // Hide sleeping and Hide detached HEAD; the exemption, on by default, is no filter (only turning it off narrows).
  assert.equal(menu.activeFilterCount, 2)
  assert.equal(menu.label, 'Workspace options (2 filters active)')
  const props = menu.sections[2].items[3]
  assert.ok(props.kind === 'properties')
  assert.equal(props.valueLabel, '1') // PR/MR link is the one Show properties row that is on
  assert.deepEqual(props.activityLayout?.choices.map((c) => c.label), ['Compact', 'Full list'])
})

test("Hide bot workspaces shows with bots on this computer, and while off so it can be undone (HideBotCreatedFilterRow)", () => {
  const withBots = { ...reads(), bots: { listing: { bots: [{ id: 'b1' }] } } } as unknown as OrcaReads
  const row = (menu: ReturnType<typeof workspaceOptions>) => menu.sections.at(-1)!.items.find((item) => item.key === 'hideBotCreatedWorkspaces')
  assert.equal(row(workspaceOptions(withBots, {}))?.label, 'Hide bot workspaces')
  assert.equal(row(workspaceOptions(reads(), { hideBotCreatedWorkspaces: false })) !== undefined, true)
  assert.equal(row(workspaceOptions(reads(), {})), undefined)
})

test('one project hides the project picker; a filter on a project the picker cannot show offers Clear project filter', () => {
  assert.deepEqual(keys(workspaceOptions(reads({}, [repo('alpha')]), {}))[0], 'group: groupBy')
  const menu = workspaceOptions(reads({}, [repo('alpha')]), { filterRepoIds: ['alpha'] })
  assert.equal(menu.clearProjectFilter, true)
})

test("each choice writes what Orca's own setter writes, and the per-device fields stay Fire's", () => {
  const r = reads({ experimentalNewWorktreeCardStyle: false })
  assert.deepEqual(workspaceOptionWrite(r, {}, 'groupBy', 'none'), { ui: { groupBy: 'none', collapsedGroups: [] } })
  assert.deepEqual(workspaceOptionWrite(r, {}, 'hideDetachedHeadWorkspaces', true), { ui: { hideDetachedHeadWorkspaces: true } })
  assert.deepEqual(workspaceOptionWrite(r, {}, 'hideSleepingWorkspaces', true), { ui: { hideSleepingWorkspaces: true } })
  assert.deepEqual(workspaceOptionWrite(r, {}, 'cardStyle', 'v2'),
    { settings: { experimentalNewWorktreeCardStyle: true, experimentalWorktreeCardV2: true } })
  assert.deepEqual(workspaceOptionWrite(r, {}, 'cardLayout', 'compact'), {
    settings: { compactWorktreeCards: true },
    ui: { worktreeCardProperties: ['status'], _worktreeCardModeDefaulted: true }
  })
  const props = workspaceOptionWrite(r, { worktreeCardProperties: ['status', 'unread'] as never }, 'cardProperty', { id: 'pr', checked: true })
  assert.deepEqual(props, { ui: { worktreeCardProperties: ['status', 'unread', 'pr'], _worktreeCardModeDefaulted: false } })
  assert.deepEqual(workspaceOptionWrite(r, {}, 'agentModel', true), { local: { showAgentModels: true } })
  assert.deepEqual(workspaceOptionWrite(r, {}, 'hideBotCreatedWorkspaces', false), { local: { hideBotCreatedWorkspaces: false } })
  assert.throws(() => workspaceOptionWrite(r, {}, 'sidebarWidth', 3))
})
