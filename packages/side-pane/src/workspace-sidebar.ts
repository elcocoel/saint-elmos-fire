import type { SidebarPreferences, TreeProject, TreeWorkspace, WorkspaceSidebar } from '@elmo/orca-client/orca-tree';
import { externalWorktreeVisible, type WorktreeVisibility } from './workspace-preferences';

export type WorkspaceSettings = Readonly<{
  duplicatePins: boolean;
  setDuplicatePins: (value: boolean) => void;
  projects: readonly TreeProject[];
  selectedRepo?: string;
  workspace?: string;
  renameProject: (repo: string, name: string) => Promise<boolean>;
  /** Which panel draws Orca's workspaces (Settings › Sidebar); absent where the door does not offer it. */
  organizer?: 'orca' | 'fire';
  setOrganizer?: (value: 'orca' | 'fire') => void;
}>;

export type WorkspaceEntry = Readonly<{ workspace: TreeWorkspace; project: TreeProject; parents: readonly TreeWorkspace[] }>;

export function browseWorkspaces(projects: readonly TreeProject[], query = ''): WorkspaceEntry[] {
  const words = query.toLowerCase().trim().split(/\s+/);
  const entries: WorkspaceEntry[] = [];
  function visit(workspace: TreeWorkspace, project: TreeProject, parents: readonly TreeWorkspace[]) {
    const text = [workspace.name, workspace.branch, project.name, ...parents.map((parent) => parent.name)].join(' ').toLowerCase();
    if (!workspace.archived && !workspace.unregistered && words.every((word) => text.includes(word))) {
      entries.push({ workspace, project, parents });
    }
    for (const child of workspace.children ?? []) visit(child, project, [...parents, workspace]);
  }
  for (const project of projects) for (const workspace of project.workspaces) visit(workspace, project, []);
  return entries;
}

export type WorkspaceGroup = TreeProject & { key: string };

export function workspaceVisibility(projects: readonly TreeProject[], prefs: SidebarPreferences, visibility?: WorktreeVisibility, reveal?: string | null) {
  const knownRepos = new Set(projects.map((project) => project.repo));
  const selectedRepos = new Set(prefs.filterRepoIds?.filter((id) => knownRepos.has(id)));
  return (row: TreeWorkspace, project: TreeProject): boolean => {
    if (row.id === reveal) return true;
    if (visibility && !row.defaultBranch && row.kind !== 'folder' && !externalWorktreeVisible(row, visibility)) return false;
    if (selectedRepos.size && !selectedRepos.has(row.repo || project.repo || '')) return false;
    if ((prefs.hideDefaultBranchWorkspace && row.defaultBranch) || (prefs.hideDetachedHeadWorkspaces && row.detached)
        || (prefs.hideCliCreatedWorkspaces && row.cli) || (prefs.hideAutomationGeneratedWorkspaces && row.automation)
        || (prefs.hideWorkspacesFromOtherDevices && row.otherClient)) return false;
    if (prefs.showActiveOnly && row.sleeping) return false;
    return prefs.showSleepingWorkspaces !== false || !row.sleeping || !!(row.defaultBranch && prefs.alwaysShowDefaultBranchWorkspace);
  };
}

export function groupWorkspaces(
  projects: readonly TreeProject[],
  prefs: SidebarPreferences,
  statuses: WorkspaceSidebar['statuses'],
  duplicatePins: boolean,
  reveal: string | null,
  visibility?: WorktreeVisibility,
): WorkspaceGroup[] {
  const visible = workspaceVisibility(projects, prefs, visibility, reveal);
  const pinned: TreeWorkspace[] = [];
  const groups = new Map<string, WorkspaceGroup>();
  const statusNames = new Map(statuses.map(({ id, label }) => [id, label]));
  const machineNames = new Map<string, string>();

  const compare = (a: TreeWorkspace, b: TreeWorkspace) => {
    if (prefs.sortBy === 'manual') return (b.manualOrder ?? 0) - (a.manualOrder ?? 0);
    if (prefs.sortBy === 'name') return a.name.localeCompare(b.name);
    if (prefs.sortBy === 'smart') {
      const attention = (row: TreeWorkspace) => row.chats.some((c) => c.state === 'blocked' || c.state === 'waiting') ? 3
        : row.unread ? 2 : row.chats.some((c) => c.state === 'working') ? 1 : 0;
      const difference = attention(b) - attention(a);
      if (difference) return difference;
    }
    const recent = (row: TreeWorkspace): number => Math.max(row.lastActivityAt ?? 0, 0, ...row.chats.map((c) => c.lastActiveAt ?? 0),
      ...(row.children ?? []).map(recent));
    return recent(b) - recent(a);
  };

  const byProject = prefs.groupBy === 'repo' || prefs.groupBy === undefined;
  const nest = byProject && prefs.showWorkspaceLineage !== false;
  function visit(row: TreeWorkspace, project: TreeProject): TreeWorkspace[] {
    const children = (row.children ?? []).flatMap((child) => visit(child, project)).sort(compare);
    if (!visible(row, project)) return children;
    const leaf = { ...row, children: [] };
    if (row.pinned) {
      pinned.push(leaf);
      if (!duplicatePins) return children;
    }
    return nest ? [{ ...row, children }] : [leaf, ...children];
  }

  for (const project of projects) {
    for (const row of project.workspaces.flatMap((root) => visit(root, project))) {
      const machine = row.machine ?? 'local';
      if (machine !== 'local' && !machineNames.has(machine)) machineNames.set(machine, `Remote host ${machineNames.size + 1}`);
      const key = byProject ? project.id : prefs.groupBy === 'workspace-status'
        ? `status:${row.status ?? ''}` : `host:${machine}`;
      const name = byProject ? project.name : prefs.groupBy === 'workspace-status'
        ? statusNames.get(row.status ?? '') ?? 'Other status' : machineNames.get(machine) ?? 'Local host';
      const current = groups.get(key);
      if (current) groups.set(key, { ...current, workspaces: [...current.workspaces, row] });
      else groups.set(key, { ...project, id: key, key, name, workspaces: [row] });
    }
  }
  return [
    ...(pinned.length ? [{ key: 'pinned', id: 'pinned', name: 'Pinned', lastActiveAt: 0, workspaces: pinned.sort(compare) }] : []),
    ...[...groups.values()].map((group) => ({ ...group, workspaces: [...group.workspaces].sort(compare) })),
  ];
}

export type VisitHistory = { entries: string[]; at: number };

export function recordVisit(history: VisitHistory | null, id: string): VisitHistory {
  if (history?.entries[history.at] === id) return history;
  const entries = [...(history?.entries.slice(0, history.at + 1) ?? []), id].slice(-50);
  return { entries, at: entries.length - 1 };
}

export function moveVisit(history: VisitHistory | null, step: number, available: ReadonlySet<string>): VisitHistory | null {
  if (!history) return null;
  for (let at = history.at + step; at >= 0 && at < history.entries.length; at += step) {
    if (available.has(history.entries[at])) return { ...history, at };
  }
  return null;
}

export type WorkspaceShortcut =
  | 'worktree.palette' | 'worktree.navigateUp' | 'worktree.navigateDown' | 'worktree.history.back' | 'worktree.history.forward'
  | 'workspace.rename' | 'workspace.selectByIndex' | 'sidebar.left.toggle' | 'sidebar.focusWorktreeList'
  | 'sidebar.projects.toggleCollapse';

