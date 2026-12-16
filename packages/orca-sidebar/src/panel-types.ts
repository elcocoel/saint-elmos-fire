// What Fire's side panel draws from Orca's organizer: plain data, no Orca type. The panel imports these types
// (through src/generated/organizer.d.ts), so they import nothing.

/** One row of Orca's sidebar, in Orca's order. */
export type PanelRow =
  | Readonly<{
      kind: 'header'
      key: string
      /** What a press on the header folds (header-event-guards.ts:58): a key in Orca's collapsedGroups. */
      collapseKey: string
      name: string
      /** Orca's count beside the name; null where Orca draws none (a host's header). */
      count: number | null
      /** Projects inside a project group sit one step in. */
      depth: number
      collapsed: boolean
    }>
  | Readonly<{
      kind: 'workspace'
      key: string
      /** Fire's workspace id: the worktree's id, or 'folder:<id>' for a folder workspace. */
      id: string
      name: string
      /** How far in Orca draws it: its project group's depth plus its lineage depth. */
      depth: number
      /** The collapsedGroups key that folds the workspaces nested under it; null when none nest. */
      lineageKey: string | null
      lineageChildren: number
      lineageCollapsed: boolean
      /** How the card draws its agents (WorktreeCardAgents.tsx): one row each, folded behind its marks, or none
       *  listed. 'none' also when the plan was made without the window reads (worktree.ps). */
      agents: CardAgentsMode
      /** The card's root agent rows in Orca's order (child lists start folded); empty without the window reads. */
      agentRows: readonly AgentRowFacts[]
      /** What Orca's card template draws on this card (card-facts.ts), in its order; empty without the window reads. */
      parts: readonly CardPart[]
      /** Where Orca's list places the card and ties it to its lineage (lineage-row-projection.ts buildLineageRowProjection). */
      frame: LineageFrame
    }>
  | Readonly<{
      kind: 'notice'
      key: string
      /** Orca's own line for it, in its English. */
      text: string
    }>

export type PanelPlan = Readonly<{
  rows: readonly PanelRow[]
  /** "Hidden projects (N)" under the list: the last hidden first, then by name. */
  hiddenProjects: readonly Readonly<{ id: string; name: string }>[]
  /** The collapsed groups the rows were planned with. */
  collapsedGroups: readonly string[]
  orca: Readonly<{ copiedFrom: string; running: string | null; same: boolean }>
  /** Facts Orca's window organizes with that shipped reads do not give: left empty, never guessed. */
  emptyFacts: readonly string[]
  /** "Hide sleeping" is on in Orca, and who sleeps is an empty fact: that one filter is not applied. */
  sleepingFilter: 'off' | 'applied' | 'not-applied'
  /** Window facts no shipped read carries, named (card-agents.ts); empty when planned without the window reads. */
  gaps: readonly string[]
  /** Orca's Bots section (bots-view.ts); null when the bot reads are not in hand. */
  bots: BotsPlan | null
  /** Orca's Agents body (agents-view.ts); null when planned without the window reads. */
  agents: AgentsPlan | null
}>

/** One row of the Agents list (activity-thread-row.tsx): what ActivityThreadRow draws, in Orca's English. */
export type AgentsRowFacts = {
  /** The agent pane's key. */
  key: string
  title: string
  /** The row's status glyph (activityThreadStatusId): working, done, failed, ... */
  status: string
  unread: boolean
  /** The compact age (EventTime compact). */
  time: string
  /** The status line under the title: the agent's last message or tool, or its state's words; null when none. */
  line: string | null
  lineKind: 'tool' | 'message' | 'state' | 'none'
  /** The agent's name (AgentTypeIcon's label). */
  agent: string
  /** The project chip and the workspace name, when the row names them (activityThreadRowIdentity). */
  project: string | null
  workspace: string | null
  /** The row offers Clear: a finished outcome with no live work (activity-clear-completed.ts:10-17). */
  clearable: boolean
}

export type AgentsGroupPlan = {
  key: string
  /** The header's words; '' when ungrouped (no header). */
  label: string
  /** A status group's glyph. */
  state: string | null
  count: number
  folded: boolean
  rows: AgentsRowFacts[]
}

export type AgentsPlan = {
  /** 'window': the desktop window's own Agents-list verdicts (worktree.ps `activity`); 'ps': Orca's thread build over the
   *  ps rows, when no desktop window published them. */
  source: 'window' | 'ps'
  groupBy: 'none' | 'status' | 'project' | 'worktree' | 'agent'
  readFilter: 'all' | 'unread'
  showChildAgents: boolean
  compactMode: boolean
  showSearch: boolean
  query: string
  collapsedGroupKeys: string[]
  groups: AgentsGroupPlan[]
  /** Nothing is listed: "No agent activity matches these filters." */
  empty: boolean
  count: number
  /** The panes Mark all read reads (every thread but hidden children, filters aside), unread ones only. */
  markAllReadKeys: string[]
  /** The visible rows Clear completed clears. */
  clearCompletedKeys: string[]
  /** How many Agents scope filters are on (the options button's "N filters"). */
  scopeFilterCount: number
  /** The Agents scope (activity-scope-filter-controls.tsx), each client's own. */
  scope: { hideAutomation: boolean; hideCli: boolean; hideOtherDevices: boolean; filterRepoIds: string[]; visibleHostIds: string[] | null }
  /** The inbox, when this profile draws it in place of the list (app rail and activity center on). */
  inbox: InboxPlan | null
  /** The inbox's groups to commit for this visit (window state); null without the inbox. */
  inboxRanks: ReadonlyMap<string, { at: number; top: boolean }> | null
  gaps: string[]
}

/** One inbox row as Orca draws it (activity-inbox-entries.tsx): an agent's (AgentEntryRow, :193-232), a bot item's
 *  (ItemEntryRow, :257-307) or an access request's (AccessEntryRow, :309-352). */
export type InboxRowFacts = {
  kind: 'agent' | 'item' | 'access'
  /** The entry's key: `agent:<paneKey>`, `item:<host>\0<bot>:<uid>` or `access:<host>:<request>`. */
  key: string
  /** The agent's pane; null on an item or access row. */
  paneKey: string | null
  /** The row's bot (its workspace's, the item's, the request's when listed); null otherwise. */
  botId: string | null
  /** The agent's task title, or its bot's name for a bot's row (the requester's for a request no listed bot has). */
  title: string
  avatar: { bot: string } | { agent: string }
  time: string
  /** The row's turn time (what a read marks up to). */
  at: number
  line: string | null
  /** The agent's dot state; null on an item or access row, which draw none. */
  status: string | null
  /** "<state> · <workspace>" (or the task title for a bot's row); "#<n> · <ask>" for an item; "Access request · <source>
   *  · Expires in <left>" for a request. */
  context: string
  /** The "To do" badge: an agent blocked on the user. */
  todo: boolean
  read: boolean
  /** Read/unread and select apply (news, not a to-do). */
  news: boolean
  clearable: boolean
}

/** The Agents inbox (ActivityInbox.tsx). */
export type InboxPlan = {
  source: 'window' | 'ps'
  /** Unreads is the Agents read filter (agentsReadFilter). */
  readFilter: 'all' | 'unread'
  statusFilter: 'all' | 'attention' | 'done' | 'failed'
  query: string
  /** The toolbar shows (with rows, or while a status filter is set). */
  toolbar: boolean
  rows: InboxRowFacts[]
  count: number
  /** What the empty list says: null with rows; 'no-match' (Clear filters), 'show-read' (Show read activity), 'caught-up'. */
  empty: null | 'no-match' | 'show-read' | 'caught-up'
  /** Mark all read is enabled. */
  hasUnread: boolean
  markAllReadKeys: string[]
  gaps: string[]
}

export type BotChatPlan = {
  /** The chat's id, which is its session id (BotSidebarChats.tsx:43). */
  chatId: string
  title: string
  origin: string
  /** It has workspaces under it, so it folds (bot-sidebar-tree.ts BotSidebarChatView). */
  foldable: boolean
  open: boolean
}

export type BotEntryPlan =
  | {
      kind: 'bot'
      key: string
      id: string
      name: string
      /** The home folder workspace's id. */
      homeId: string
      folded: boolean
      /** The collapsed-groups key its fold is saved under (BotSidebarEntry.tsx:95). */
      foldKey: string
      paused: boolean
      /** null: the host's chat read is not in hand, so Orca lists nothing under the row yet (BotSidebarEntry.tsx:109). */
      chats: BotChatPlan[] | null
      /** Settled chats a day old, under "Show N older" (BotSidebarChats.tsx:244-258); folded on a fresh window. */
      older: BotChatPlan[]
    }
  | { kind: 'group'; key: string; id: string; name: string; homeId: string }

export type BotsPlan = {
  /** settings.botsEnabled (bots-enabled.ts:9-16) on the Workspaces body (sidebar-keyboard-cycle-state.ts:25-33). */
  shown: boolean
  /** sidebar/index.tsx:311: Bots above the projects unless sidebarProjectsFirst. */
  position: 'above' | 'below'
  folded: boolean
  /** Projects fold only while Bots is shown (sidebar/index.tsx:212-215). */
  projectsFolded: boolean
  entries: BotEntryPlan[]
  /** SidebarBotsSection.tsx:318-330: what shows when nothing lists. */
  empty: 'none' | 'no-match' | 'first-bot'
  gaps: string[]
}

export type CardAgentsMode = 'rows' | 'folded' | 'none'

/** One agent row of a workspace card, with the facts Orca's row draws (DashboardAgentRow.tsx). */
export type AgentRowFacts = Readonly<{
  /** Orca's pane key: `structured-agent-session-<session>` for a chat, `<tab>:<leaf>` for a terminal agent. */
  key: string
  title: string
  /** Orca's dot state (agentRowDisplayDotState): working, monitoring, blocked, waiting, done, idle, unverifiable,
   *  failed, interrupted or unconfirmed. */
  dot: string
  agentType: string
  /** Shown only with "Agent model on rows"; null when not shown. */
  model: string | null
  message: string | null
  /** The row's time: a full row's "5m ago" or "just now" (done, else started), a compact row's short age. */
  time: string | null
  /** A full row's tool step or status line ("Stopping…"); a compact row's status line. Null when none is drawn. */
  line: string | null
  /** A full row's "interrupted" mark: 'user' when the user stopped it. */
  interrupted: 'user' | 'other' | null
  /** The child count beside a row with children (lineage); null without children. */
  children: number | null
  /** Child lists start collapsed on every launch (worktree-card-agents-expansion-state.ts:9). */
  childrenFolded: boolean
  /** The row's lineage children as Orca's card draws them when the row is opened (WorktreeCardAgents.tsx
   *  AgentBranchChildren): the active ones in order, each with its own children. */
  childRows: readonly AgentRowFacts[]
  /** The children Orca folds behind "N idle" under the active ones: two or more idle children, else none
   *  (worktree-card-idle-child-agents.tsx partitionIdleChildAgents). */
  idleRows: readonly AgentRowFacts[]
  /** While the row is folded, its most urgent child state that is not quiet, for its dot (buildCollapsedChildAgentSignalStates);
   *  null when every child is idle, done or unverifiable. */
  childSignal: string | null
}>

/** The facts Orca's card order reads for one chat (worktree-agent-row-order.ts). */
export type CardChatFacts = Readonly<{
  /** The row's last tiebreak (Orca's paneKey); null when Orca does not ship it. */
  key?: string | null
  /** When the agent's session started; null when Orca does not ship it. */
  startedAt?: number | null
  /** The tab's place in its workspace, and when it was made (Orca's tab record). */
  tabSortOrder?: number | null
  tabCreatedAt?: number | null
}>

/** Where a card part sits: beside the card (Orca's status lane), on the title line, on Line 2 (the meta row), or below. */
export type CardPartLine = 'lane' | 'title' | 'meta' | 'below'

/** One part Orca's card template draws (card-element-registry.ts names them), with the fact it shows. */
export type CardPart = Readonly<{
  part: string
  line: CardPartLine
  text?: string
  count?: number
  folded?: boolean
  /** Indicators: its marks in Orca's order (ports, links, comment, automation, cli, issues, jira, linear, reviews). */
  items?: readonly string[]
}>

/** One choice of a Workspace options submenu, in Orca's words (workspace-view-options.ts). */
export type WorkspaceOptionChoice = Readonly<{ id: string; label: string; description?: string }>

/** One row of Orca's Workspace options menu (workspace-options-menu-items.tsx), with its value now. */
export type WorkspaceOptionItem =
  | Readonly<{ kind: 'choice'; key: string; label: string; value: string; valueLabel: string; choices: readonly WorkspaceOptionChoice[] }>
  | Readonly<{ kind: 'projects'; key: string; label: string; valueLabel: string;
      projects: readonly Readonly<{ id: string; name: string; checked: boolean }>[] }>
  | Readonly<{ kind: 'properties'; key: string; label: string; valueLabel: string | null;
      /** PR-focused cards' "Details row" (settings.worktreeCardDetailsRow); null where Orca draws none. */
      detailsRow: boolean | null
      properties: readonly Readonly<{ id: string; label: string; checked: boolean }>[]
      /** "Agent model": a pairing-local field, kept in Fire's copy. */
      agentModel: boolean
      /** "Agent activity layout", under Show properties only. */
      activityLayout: Readonly<{ value: string; choices: readonly WorkspaceOptionChoice[] }> | null }>
  | Readonly<{ kind: 'toggle'; key: string; label: string; checked: boolean; indented: boolean }>

/** Orca's Workspace options menu: its button's words, "Clear project filter" when Orca offers it, and its sections in
 *  menu order (a null heading draws none). */
export type WorkspaceOptionsMenu = Readonly<{
  label: string
  activeFilterCount: number
  clearProjectFilter: boolean
  sections: readonly Readonly<{ section: string; heading: string | null; items: readonly WorkspaceOptionItem[] }>[]
}>

/** What one choice writes, as Orca's setter writes it: `ui` by ui.set, `settings` by settings.update, `local` into
 *  Fire's copy of the pairing-local fields. */
export type WorkspaceOptionWrite = Readonly<{
  ui?: Readonly<Record<string, unknown>>
  settings?: Readonly<Record<string, unknown>>
  local?: Readonly<Record<string, unknown>>
}>

/** One ancestor's line passing through a row (lineage-row-projection.ts LineageRail): x in px from the row's left. */
export type LineageRail = Readonly<{ x: number; next: LineageRail | null }>

/** A row's tree connectors (lineage-row-projection.ts LineageRowGuides), drawn by Orca's LineageGuides. */
export type LineageGuideFacts = Readonly<{
  rails: LineageRail | null
  branch: Readonly<{ x: number; to: number; last: boolean }> | null
  stem: number | null
}>

/** A workspace card's place in Orca's list (lineage-row-projection.ts LineageRowFrame), in Orca's px. A family is a
 *  workspace and the workspaces nested under it: no gap inside it, each child's surface set in from its parent's. */
export type LineageFrame = Readonly<{
  /** The key of the family's first row (its root). */
  root: string
  /** Whether the root has children, shown or folded: Orca paints such a family as one band while it holds the active
   *  workspace (getActiveFamilyRoots). */
  family: boolean
  /** Whether this is the family's last row. */
  last: boolean
  /** The card surface's left and right insets. */
  left: number
  right: number
  /** Space above the card, and below it: the gap to the next family, and the family's closing space on its last row. */
  before: number
  after: number
  closing: number
  guides: LineageGuideFacts | null
}>
