// A door's own folder: a door that shows only the chats whose working folder is one folder on this machine (or under it),
// from every connected app, sets it here once, before or as its page starts. The trees the page reads (the engine's
// projection, companion-projection.ts, and the HTTP read, fetchTree) are then that folder's alone: the side panel, the
// rail's counts, the panes and their prune, the window's chat list for agents. A new chat in any app starts in the
// folder (the tree's `start`). Fire's own window never sets one, so its trees are the engine's, object for object.
'use client';

import { useSyncExternalStore } from 'react';
import type { OrcaTree, TreeChat, TreeProject, TreeWorkspace } from './orca-tree';

export type TreeScope = Readonly<{
  /** The folder whose chats the door shows; null while the door is still reading it (no chat shows until then). */
  folder: string | null;
  /** The app a new chat starts in by default (an id from GET /api/homes); null: the rail's pick. */
  app?: string | null;
}>;

let scope: TreeScope | null = null;
const listeners = new Set<() => void>();

/** The door's scope; null (Fire's window) leaves every tree as the engine sends it. */
export function treeScope(): TreeScope | null {
  return scope;
}

export function setTreeScope(next: TreeScope | null): void {
  const same = next === scope || (!!next && !!scope && next.folder === scope.folder && (next.app ?? null) === (scope.app ?? null));
  if (same) return;
  scope = next ? { folder: next.folder === null ? null : clean(next.folder), app: next.app ?? null } : null;
  for (const listener of listeners) listener();
}

export function onTreeScope(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useTreeScope(): TreeScope | null {
  return useSyncExternalStore(onTreeScope, treeScope, () => null);
}

/** A folder written one way: forward slashes, no trailing slash (the root stays "/"). */
function clean(folder: string): string {
  const forward = folder.replace(/\\/g, '/');
  return forward.length > 1 ? forward.replace(/\/+$/, '') : forward;
}

/** `path` is `folder` or inside it. */
export function underFolder(path: string | null | undefined, folder: string): boolean {
  if (!path) return false;
  const at = clean(path);
  return at === folder || at.startsWith(folder.endsWith('/') ? folder : `${folder}/`);
}

/** A folder named by a workspace id (`<app>~<folder>`, as the engine names an app's workspace by its folder). */
function idFolder(id: string): string | null {
  const at = id.indexOf('~');
  const rest = at < 0 ? '' : id.slice(at + 1);
  return /^(\/|[A-Za-z]:[\\/])/.test(rest) ? rest : null;
}

/** Where a workspace's chats run: its folder, from whichever field its app gives. */
export function workspaceFolder(workspace: TreeWorkspace): string | null {
  return workspace.path ?? workspace.location?.path ?? idFolder(workspace.id);
}

function chatIn(chat: TreeChat, workspaceIn: boolean, folder: string): boolean {
  return typeof chat.folder === 'string' ? underFolder(chat.folder, folder) : workspaceIn;
}

/** A workspace cut to the scope: null when neither it nor any workspace nested in it holds the folder. A workspace of
 *  the folder itself stays even with no chat yet (its + starts the first). A nested one in the folder under a parent
 *  outside it comes up a level (`lifted`). */
function scopeWorkspace(workspace: TreeWorkspace, folder: string, lifted: TreeWorkspace[]): TreeWorkspace | null {
  const own = underFolder(workspaceFolder(workspace), folder);
  const chats = workspace.chats.filter((chat) => chatIn(chat, own, folder));
  const hidden = workspace.hidden?.filter((chat) => chatIn(chat, own, folder));
  const children: TreeWorkspace[] = [];
  for (const child of workspace.children ?? []) {
    const kept = scopeWorkspace(child, folder, lifted);
    if (kept) children.push(kept);
  }
  if (!own && !chats.length && !hidden?.length) {
    lifted.push(...children);
    return null;
  }
  return {
    ...workspace, chats,
    ...(workspace.hidden ? { hidden: hidden ?? [] } : {}),
    ...(workspace.children ? { children } : {}),
    ...(own ? {} : { closed: [] }),
  };
}

const memo = new WeakMap<OrcaTree, { scope: TreeScope; home: string; tree: OrcaTree }>();

/** `tree` (the app `home`'s) as the door's scope shows it; the same object while neither changes. */
export function scopedTree(tree: OrcaTree, home: string): OrcaTree {
  const now = scope;
  if (!now) return tree;
  const kept = memo.get(tree);
  if (kept && kept.scope === now && kept.home === home) return kept.tree;
  const folder = now.folder;
  const cut = (list: readonly TreeProject[]) => {
    const projects: TreeProject[] = [];
    for (const project of folder === null ? [] : list) {
      const lifted: TreeWorkspace[] = [];
      const shown = project.workspaces.flatMap((workspace) => {
        const one = scopeWorkspace(workspace, folder!, lifted);
        return one ? [one] : [];
      });
      shown.push(...lifted);
      if (shown.length) projects.push({ ...project, workspaces: shown });
    }
    return projects;
  };
  const projects = cut(tree.projects);
  const workspaces = projects.flatMap((project) => project.workspaces);
  const ids = new Set<string>();
  const visit = (workspace: TreeWorkspace) => {
    ids.add(workspace.id);
    for (const chat of workspace.chats) ids.add(chat.sessionId);
    for (const chat of workspace.hidden ?? []) ids.add(chat.sessionId);
    (workspace.children ?? []).forEach(visit);
  };
  workspaces.forEach(visit);
  const scoped: OrcaTree = {
    ...tree,
    projects,
    ...(tree.helpers ? { helpers: cut(tree.helpers) } : {}),
    selected: tree.selected && ids.has(tree.selected) ? tree.selected : null,
    ...(tree.sidebar ? { sidebar: { ...tree.sidebar,
      activeWorkspace: tree.sidebar.activeWorkspace && ids.has(tree.sidebar.activeWorkspace) ? tree.sidebar.activeWorkspace : null } } : {}),
    ...startIn(tree, home, folder, workspaces),
  };
  memo.set(tree, { scope: now, home, tree: scoped });
  return scoped;
}

/** Where a new chat starts in the scope: an app that starts chats in a folder starts them in the door's; Orca in the
 *  workspace it keeps for the folder, else in its "Add a project" step, at the folder. */
function startIn(tree: OrcaTree, home: string, folder: string | null, workspaces: readonly TreeWorkspace[]): Partial<OrcaTree> {
  if (folder === null) return {};
  const name = folder.split('/').filter(Boolean).pop() ?? folder;
  if (home !== 'orca') {
    return tree.start ? { start: { worktreeId: `${home}~${folder}`, name, path: folder } } : {};
  }
  const own = workspaces.find((workspace) => {
    const at = workspaceFolder(workspace);
    return !!at && clean(at) === folder;
  });
  return { start: own ? { worktreeId: own.id, name: own.name, path: folder } : { worktreeId: '', name, path: folder } };
}

/** Every app's tree, scoped; the same record while nothing in it changes. */
const recordMemo = new WeakMap<Readonly<Record<string, OrcaTree>>, { scope: TreeScope | null; trees: Readonly<Record<string, OrcaTree>> }>();
export function scopedTrees(trees: Readonly<Record<string, OrcaTree>>): Readonly<Record<string, OrcaTree>> {
  const now = scope;
  if (!now) return trees;
  const kept = recordMemo.get(trees);
  if (kept && kept.scope === now) return kept.trees;
  const scoped = Object.fromEntries(Object.entries(trees).map(([home, tree]) => [home, scopedTree(tree, home)]));
  recordMemo.set(trees, { scope: now, trees: scoped });
  return scoped;
}
