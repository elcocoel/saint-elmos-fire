import type { OrcaTree, SidebarPreferences, TreeProject, TreeWorkspace } from '@elmo/orca-client/orca-tree';
import { workspaceVisibility } from '@elmo/side-pane/workspace-sidebar';
import type { WorktreeVisibility } from '@elmo/side-pane/workspace-preferences';
import type { Notice } from './rules';

type Location = { hidden: boolean; title?: string; host?: string };
export type NotificationLocations = ReadonlyMap<string, ReadonlyMap<string, Location>>;

export function notificationLocations(trees: Readonly<Record<string, OrcaTree>>, sidebar: Record<string, SidebarPreferences>,
  hideOtherDevices: boolean, external: WorktreeVisibility | undefined): NotificationLocations {
  const result = new Map<string, Map<string, Location>>();
  for (const [home, tree] of Object.entries(trees)) {
    const locations = new Map<string, Location>();
    const prefs = { ...(sidebar[home] ?? tree.sidebar?.preferences), hideWorkspacesFromOtherDevices: hideOtherDevices };
    const visible = workspaceVisibility(tree.projects, prefs, external);
    function visit(workspace: TreeWorkspace, project: TreeProject, nativeHidden: boolean) {
      const host = workspace.machine ?? undefined;
      const homeHidden = nativeHidden || workspace.archived === true || (external === undefined && workspace.hiddenInOrca === true);
      const hidden = homeHidden || !visible(workspace, project);
      locations.set(workspace.id, { hidden, host });
      for (const chat of workspace.chats) locations.set(chat.sessionId, { hidden, host, title: chat.title });
      for (const chat of workspace.hidden ?? []) locations.set(chat.sessionId, { hidden: true, host, title: chat.title });
      for (const child of workspace.children ?? []) visit(child, project, homeHidden);
    }
    for (const project of tree.projects) for (const workspace of project.workspaces) visit(workspace, project, false);
    result.set(home, locations);
  }
  return result;
}

export function noticeLocation(locations: NotificationLocations, notice: Pick<Notice, 'home' | 'chat' | 'workspace'>) {
  const home = locations.get(notice.home);
  return (notice.chat ? home?.get(notice.chat) : undefined) ?? (notice.workspace ? home?.get(notice.workspace) : undefined);
}

export function addressNotice(notice: Notice, locations: NotificationLocations): Notice {
  const scope = noticeLocation(locations, notice);
  return { ...notice, hidden: notice.hidden || !!scope?.hidden, host: notice.host ?? scope?.host };
}
