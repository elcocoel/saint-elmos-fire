// Facts Orca's window organizes with that shipped Orca reads do not give Fire. The reader leaves each one empty,
// never guessed, and every result names them. Each entry says what Orca's window has and why Fire has nothing.
export type EmptyFact = { name: string; orcaHas: string; why: string }

export const EMPTY_FACTS: readonly EmptyFact[] = [
  {
    name: 'sleeping',
    orcaHas: 'tabs, PTYs, browser tabs, structured chats and live agents per workspace (use-visible-worktrees.ts:118-165)',
    why: 'window state; no shipped read. With "Hide sleeping" on, the reader cannot tell who sleeps and does not apply that one filter (see sleepingFilter in the result).'
  },
  {
    name: 'live Smart attention',
    orcaHas: 'tabsByWorktree, agentStatusByPaneKey, runtimePaneTitlesByTabId, ptyIdsByTabId, terminalLayoutsByTabId (use-sort-order.ts:80-94)',
    why: 'window state; the reader passes Orca\'s own NO_LIVE_SMART_SORT_SOURCES, so Smart sorts cold (sortOrder, then label, then host).'
  },
  {
    name: 'window activity stamps',
    orcaHas: 'worktreeActivityStamps, folderActivityStamps (use-sort-order.ts:69-74)',
    why: 'window state; the reader passes Orca\'s own NO_ACTIVITY_STAMPS, so rows keep their persisted lastActivityAt.'
  },
  {
    name: 'PR group',
    orcaHas: 'prCache (WorktreeList.tsx:150-152), read only when grouping by PR status (use-section-rows.ts:148)',
    why: 'the window\'s hosted review cache; no shipped read.'
  },
  {
    name: 'pending creations',
    orcaHas: 'pendingWorktreeCreations (use-section-rows.ts:124-130)',
    why: 'the window\'s own in-flight creates; Orca\'s key selector also reaches i18n at runtime, so it is not carried.'
  },
  {
    name: 'hidden VM checkouts',
    orcaHas: 'readHiddenVmCheckouts() (use-visible-worktrees.ts:172, use-empty-project-placeholders.ts:27)',
    why: 'the window\'s own in-flight VM creates; its module reads window.api, so it is not carried.'
  },
  {
    name: 'host labels',
    orcaHas: 'host options from SSH targets, runtime environments, WSL and VM hosts (use-section-rows.ts:131-141)',
    why: 'window state; buildSidebarHostOptions reaches the whole renderer at runtime, so it is not carried. No host sections are drawn.'
  },
  {
    name: 'paired devices',
    orcaHas: 'runtimeEnvironments and host statuses (use-visible-worktrees.ts:111-115); paired hosts\' board columns (use-workspace-board-statuses.ts:16-38)',
    why: 'window state; the reader uses Orca\'s EMPTY_PAIRED_DEVICE_IDS_BY_ENVIRONMENT and the local board columns only.'
  },
  {
    name: 'hide workspaces from other devices',
    orcaHas: 'ui.hideWorkspacesFromOtherDevices',
    why: 'ui.get leaves it out as pairing-local (pairing-local-ui-fields.ts:9); hydration reads it as false.'
  },
  {
    name: 'manual project order',
    orcaHas: 'ui.manualRepoOrder (ui-slice-hydration-actions.ts:80-81)',
    why: 'ui.get leaves it out as pairing-local (pairing-local-ui-fields.ts:12); repo.list keeps the catalog order.'
  },
  {
    name: 'host section order',
    orcaHas: 'ui.workspaceHostOrder (use-section-rows.ts:108)',
    why: 'ui.get leaves it out as pairing-local (pairing-local-ui-fields.ts:13).'
  },
  {
    name: 'bot listings',
    orcaHas: 'useBotListedWorktreeIdentities (use-visible-worktrees.ts:106)',
    why: 'window state (bots, stamped bot rows); none are listed under a bot.'
  },
  {
    name: 'WSL-moved projects',
    orcaHas: 'wslMovedProjects (ui-slice-hydration-actions.ts:85-87)',
    why: 'window state; its module reaches i18n at runtime. Only widens which filter ids stay valid.'
  },
  {
    name: 'cross-store and folder lineage parents',
    orcaHas: 'selectSidebarLineageParentIdentities (use-visible-worktrees.ts:116, use-section-rows.ts:107)',
    why: 'its inputs come from worktree.lineageList through the window\'s store, and its RuntimeStatuses type import reaches the whole store, so it is not carried. Orca passes undefined too while no store holds such a parent.'
  },
  {
    name: 'window ownership',
    orcaHas: 'the window ownership index: which Orca window owns each workspace, project and bot (use-visible-worktrees.ts:104, 120-124; use-host-visible-scope.ts:45-47)',
    why: 'window state Orca keeps among its own windows; Fire reads Orca from outside them, as its paired web client does, where canHidePoppedOut is false (window-ownership-identity.ts:62-72). No workspace counts as popped out: no window marker rows, no "In other windows" group, and a workspace open in another Orca window is not spared from Hide sleeping as the main window spares it.'
  },
  {
    name: 'agent send target',
    orcaHas: 'useAgentSendTargetWorktreeId (WorktreeList.tsx:166)',
    why: 'a picker open in the window; with none, Orca uses the stored collapse state as is (use-collapsed-groups.ts:60-62).'
  }
]
