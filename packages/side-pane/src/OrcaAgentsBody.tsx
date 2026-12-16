'use client';

// Orca's Agents body in Fire's side panel, from the plan Orca's own code makes (packages/orca-sidebar/src/agents-view.ts,
// inbox-view.ts): the list SidebarAgentsList draws, or, for a profile with the app rail and the activity center on (a new
// profile's default), the inbox ActivityInbox draws (Orca 1.4.310). What is listed, grouped, folded and said on each row
// is the plan's; the look is Fire's. The options are the person's own in Fire (Orca keeps them per client), as
// activity-thread-options-menu.tsx and activity-scope-filter-controls.tsx offer them. Read, unread and clear are Orca's
// (agentActivity.*), sent only from the user's own press (orca-sidebar-writes.ts).
import type { ReactNode } from 'react';
import { SlidersHorizontal } from '@phosphor-icons/react';
import type { AgentsPlan, InboxPlan, InboxRowFacts } from '@elmo/orca-sidebar/generated/organizer';
import { SectionHead } from './OrcaPanel';
import { WorkspacePopover } from './WorkspaceSidebarControls';

/** The Agents options, as Orca's pairing-local fields name them. */
export type AgentsOptionField = 'agentsGroupBy' | 'agentsReadFilter' | 'agentsShowChildAgents' | 'agentsCompactMode' | 'agentsShowSearch'
  | 'agentsHideAutomationGeneratedWorkspaces' | 'agentsHideCliCreatedWorkspaces' | 'agentsHideWorkspacesFromOtherDevices'
  | 'agentsFilterRepoIds' | 'agentsVisibleHostIds' | 'activityInboxStatusFilter';

// activity-thread-options-menu.tsx getActivityGroupByLabel: Group by's choices, in its order and words.
const GROUP_BY: readonly [AgentsPlan['groupBy'], string][] = [
  ['none', 'None'], ['status', 'Status'], ['project', 'Project'], ['worktree', 'Worktree'], ['agent', 'Agent'],
];

/** What the Agents body's buttons do: each sends to Orca from the press itself. */
export type AgentsActions = {
  setRead: (paneKeys: readonly string[], read: boolean, upToTimestamp?: number) => void;
  clear: (paneKeys: readonly string[]) => void;
};

export function AgentsOptions({ plan, set, projects, actions }: {
  plan: AgentsPlan;
  set: (field: AgentsOptionField, value: unknown) => void;
  /** Every project, hidden ones too (SidebarRepositoryFilterSection includeHidden). */
  projects: readonly { id: string; name: string }[];
  actions: AgentsActions;
}) {
  const { scope } = plan;
  const filters = plan.scopeFilterCount + (plan.readFilter === 'unread' ? 1 : 0);
  const label = filters > 0 ? `Activity options (${filters} filter${filters === 1 ? '' : 's'})` : 'Activity options';
  const toggleProject = (id: string) => set('agentsFilterRepoIds',
    scope.filterRepoIds.includes(id) ? scope.filterRepoIds.filter((repo) => repo !== id) : [...scope.filterRepoIds, id]);
  return (
    <WorkspacePopover label={label} icon={<SlidersHorizontal aria-hidden="true" />} inProjectBand={false}>
      <div role="group" aria-label="Filters" data-orca-agents-options="">
        <label className="fm-ws-pref"><input type="checkbox" checked={plan.readFilter === 'unread'}
          onChange={(event) => set('agentsReadFilter', event.target.checked ? 'unread' : 'all')} /> Show unread only</label>
        <label className="fm-ws-pref"><input type="checkbox" checked={plan.showChildAgents}
          onChange={(event) => set('agentsShowChildAgents', event.target.checked)} /> Show child agents</label>
        <label className="fm-ws-pref"><input type="checkbox" checked={scope.hideAutomation}
          onChange={(event) => set('agentsHideAutomationGeneratedWorkspaces', event.target.checked)} /> Hide automation-created</label>
        <label className="fm-ws-pref"><input type="checkbox" checked={scope.hideCli}
          onChange={(event) => set('agentsHideCliCreatedWorkspaces', event.target.checked)} /> Hide CLI-created</label>
        {/* Shown with paired runtimes, or while on: Fire knows none, so only while on. */}
        {scope.hideOtherDevices ? <label className="fm-ws-pref"><input type="checkbox" checked
          aria-label="Hide agents in workspaces created from other Orca clients on shared remote servers"
          onChange={(event) => set('agentsHideWorkspacesFromOtherDevices', event.target.checked)} /> Hide other-client agents</label> : null}
        {projects.length > 1 ? <div className="fm-ws-projects" role="group" aria-label="Projects">
          {projects.map((project) => (
            <label key={project.id} className="fm-ws-pref"><input type="checkbox" checked={scope.filterRepoIds.includes(project.id)}
              onChange={() => toggleProject(project.id)} /> {project.name}</label>
          ))}
        </div> : null}
        {scope.visibleHostIds !== null || scope.filterRepoIds.length > 0 ? (
          <button type="button" className="fm-ws-menu-item"
            onClick={() => { set('agentsVisibleHostIds', null); set('agentsFilterRepoIds', []); }}>Show all hosts and projects</button>
        ) : null}
      </div>
      <div role="group" aria-label="View">
        <label className="fm-ws-pref">Group by
          <select aria-label="Group by" value={plan.groupBy} onChange={(event) => set('agentsGroupBy', event.target.value)}>
            {GROUP_BY.map(([value, words]) => <option key={value} value={value}>{words}</option>)}
          </select>
        </label>
        <label className="fm-ws-pref"><input type="checkbox" checked={plan.compactMode}
          onChange={(event) => set('agentsCompactMode', event.target.checked)} /> Compact mode</label>
        <label className="fm-ws-pref"><input type="checkbox" checked={plan.showSearch}
          onChange={(event) => set('agentsShowSearch', event.target.checked)} /> Show search</label>
      </div>
      <button type="button" className="fm-ws-menu-item" disabled={plan.markAllReadKeys.length === 0}
        onClick={() => actions.setRead(plan.markAllReadKeys, true)}>Mark all read</button>
      <button type="button" className="fm-ws-menu-item" disabled={plan.clearCompletedKeys.length === 0}
        onClick={() => actions.clear(plan.clearCompletedKeys)}>Clear completed</button>
    </WorkspacePopover>
  );
}

/** The inbox's head action in place of the options (sidebar-activity-body.tsx actionsTarget): Mark all read. */
export function InboxMarkAllRead({ inbox, actions }: { inbox: InboxPlan; actions: AgentsActions }) {
  return (
    <button type="button" className="fm-ws-menu-item" disabled={!inbox.hasUnread} data-orca-inbox-mark-all=""
      onClick={() => actions.setRead(inbox.markAllReadKeys, true)}>Mark all read</button>
  );
}

/** A row's own read toggle and clear (activity-thread-row.tsx, ActivityInboxRowControls.tsx). A bot item's (no pane)
 *  shows what Orca offers on it, not pressable here: its marks are Orca's to write. */
function RowControls({ paneKey, unread, canRead, clearable, at, actions }: {
  paneKey: string | null; unread: boolean; canRead: boolean; clearable: boolean; at?: number; actions: AgentsActions;
}) {
  return (
    <span className="fm-row-actions" data-orca-agents-controls="">
      {canRead ? <button type="button" className="fm-ws-menu-item" data-orca-agents-read={unread ? 'unread' : 'read'} disabled={paneKey === null}
        onClick={() => { if (paneKey !== null) actions.setRead([paneKey], unread, unread ? at : undefined); }}>{unread ? 'Mark as read' : 'Mark as unread'}</button> : null}
      {clearable ? <button type="button" className="fm-ws-menu-item" data-orca-agents-clear="" disabled={paneKey === null}
        onClick={() => { if (paneKey !== null) actions.clear([paneKey]); }}>Clear</button> : null}
    </span>
  );
}

// ActivityInboxToolbar.tsx: the status filter's choices and words.
const STATUS: readonly [InboxPlan['statusFilter'], string][] = [
  ['all', 'All statuses'], ['attention', 'Needs you'], ['done', 'Done'], ['failed', 'Failed'],
];

/** The inbox (ActivityInbox.tsx): its toolbar (Unreads, the status filter, the search), its rows, unread above read,
 *  and its empty line. `row` draws one row's body; the controls are the inbox's. */
export function OrcaInboxBody({ inbox, query, setQuery, set, row, actions }: {
  inbox: InboxPlan;
  query: string;
  setQuery: (query: string) => void;
  set: (field: AgentsOptionField, value: unknown) => void;
  row: (facts: InboxRowFacts) => ReactNode;
  actions: AgentsActions;
}) {
  const clearFilters = () => { set('activityInboxStatusFilter', 'all'); setQuery(''); set('agentsReadFilter', 'all'); };
  return (
    <div data-orca-inbox="" data-orca-inbox-source={inbox.source} data-orca-inbox-count={inbox.count}>
      {inbox.toolbar ? (
        <div className="fm-filter" role="toolbar" aria-label="Activity">
          <button type="button" className="fm-ws-menu-item" aria-pressed={inbox.readFilter === 'unread'} data-orca-inbox-unreads=""
            onClick={() => set('agentsReadFilter', inbox.readFilter === 'unread' ? 'all' : 'unread')}>Unreads</button>
          <select aria-label={inbox.statusFilter === 'all' ? 'Filter by status' : `Filter: ${STATUS.find(([v]) => v === inbox.statusFilter)?.[1]}`}
            value={inbox.statusFilter} data-orca-inbox-status="" onChange={(event) => set('activityInboxStatusFilter', event.target.value)}>
            {STATUS.map(([value, words]) => <option key={value} value={value}>{words}</option>)}
          </select>
          <input type="search" value={query} placeholder="Filter activity…" aria-label="Search activity" data-orca-inbox-search=""
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => { if (event.key === 'Escape') setQuery(''); }} />
        </div>
      ) : null}
      {inbox.rows.length ? (
        <div role="list" aria-label="Activity">
          {inbox.rows.map((facts) => (
            <div key={facts.key} role="listitem" data-orca-inbox-row={facts.key} data-orca-inbox-read={facts.read ? '' : undefined}
              data-orca-inbox-todo={facts.todo ? '' : undefined} data-orca-inbox-context={facts.context}>
              {row(facts)}
              <RowControls paneKey={facts.paneKey} unread={!facts.read} canRead={facts.news} clearable={facts.clearable} at={facts.at}
                actions={actions} />
            </div>
          ))}
        </div>
      ) : (
        <div className="fm-empty" role="status" data-orca-inbox-empty={inbox.empty ?? ''}>
          <p className="fm-empty__title">{inbox.empty === 'no-match' ? 'No matching activity' : 'You’re all caught up'}</p>
          {inbox.empty === 'no-match' ? <button type="button" className="fm-connect-copy" onClick={clearFilters}>Clear filters</button>
            : inbox.empty === 'show-read' ? <button type="button" className="fm-connect-copy" onClick={() => set('agentsReadFilter', 'all')}>Show read activity</button>
              : <p className="fm-empty__hint">Agents waiting on you, bots with tasks for you and finished work show up here. Running agents stay on their workspace cards.</p>}
        </div>
      )}
    </div>
  );
}

/** The list: a search field while Show search is on, each group under its header (none ungrouped), folded groups keep
 *  their header only, and Orca's empty line when nothing is listed. `row` draws one agent row. */
export function OrcaAgentsBody({ plan, query, setQuery, toggleGroup, row, actions }: {
  plan: AgentsPlan;
  query: string;
  setQuery: (query: string) => void;
  toggleGroup: (key: string) => void;
  row: (facts: AgentsPlan['groups'][number]['rows'][number]) => ReactNode;
  actions: AgentsActions;
}) {
  return (
    <div data-orca-agents="" data-orca-agents-source={plan.source} data-orca-agents-group-by={plan.groupBy}>
      {plan.showSearch ? (
        <div className="fm-filter">
          <input type="search" value={query} placeholder="Filter..." aria-label="Search" data-orca-agents-search=""
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => { if (event.key === 'Escape') setQuery(''); }} />
        </div>
      ) : null}
      {plan.groups.map((group) => (
        <div key={group.key} className="fm-section" data-orca-agents-group={group.key} data-orca-agents-label={group.label}
          data-orca-agents-count={group.count} data-orca-agents-folded={group.folded ? '' : undefined}>
          {plan.groupBy === 'none' ? null
            : <SectionHead title={group.label} count={String(group.count)} open={!group.folded} onToggle={() => toggleGroup(group.key)} />}
          {group.rows.map((facts) => (
            <div key={facts.key} data-orca-agents-item={facts.key}>
              {row(facts)}
              <RowControls paneKey={facts.key} unread={facts.unread} canRead clearable={facts.clearable} actions={actions} />
            </div>
          ))}
        </div>
      ))}
      {plan.empty ? (
        <div className="fm-row fm-row--muted" role="status" data-orca-agents-empty="">
          <span className="fm-label">No agent activity matches these filters.</span>
        </div>
      ) : null}
    </div>
  );
}
