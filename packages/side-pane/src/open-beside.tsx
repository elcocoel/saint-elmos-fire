// Open Beside (several workspaces and bots side by side in Fire's one window): the in-window
// counterpart of Orca's Open in New Window, on a workspace's menu, a bot's and an agent row's. The host opens it as a
// group on the right of the main area (packages/transcript/src/orca/store/window-groups.ts); where it already shows, that
// group takes focus. A host without groups (a test, another app's door) leaves it null and no menu offers it.
import { createContext, useContext } from 'react';

export type BesideTarget = Readonly<{ workspace: string } | { bot: string } | { chat: string }>;

export const OpenBesideContext = createContext<((target: BesideTarget) => void) | null>(null);
export const useOpenBeside = () => useContext(OpenBesideContext);

/** What the groups show (the user's yes: every group's workspace is marked in the sidebar): the focused
 *  group's workspace, and the workspaces the other groups show. The sidebar paints the focused one's family as it paints
 *  the active family, the others' fainter. A host without groups leaves it null and the sidebar marks only the active one. */
export type GroupWorkspaces = Readonly<{ focused: string | null; others: readonly string[] }>;
export const GroupWorkspacesContext = createContext<GroupWorkspaces | null>(null);
export const useGroupWorkspaces = () => useContext(GroupWorkspacesContext);

/** The words of the mark on a workspace another group shows. */
export const elsewhereWords = (groups: GroupWorkspaces) => `Open in ${groups.others.length > 1 ? 'another' : 'the other'} group`;

/** The menu item's words. */
export const OPEN_BESIDE = 'Open Beside';

/** The row in a workspace's or a bot's menu (Orca's "Open in New Window" row). */
export function OpenBesideItem({ target, close }: { target: BesideTarget; close: () => void }) {
  const open = useOpenBeside();
  if (!open) return null;
  return <button type="button" role="menuitem" className="fm-ws-menu-item" data-open-beside=""
    onClick={() => { close(); open(target); }}>{OPEN_BESIDE}</button>;
}
