// Fire host file: the side panel's order settles instead of jumping.
//
// Ported from stablyai/orca @ ccd4592: src/shared/sidebar-list/sort-settle.ts (reduceSortSettle,
// SORT_SETTLE_MS) and its use in src/renderer/src/components/sidebar/worktree-list/listing/use-sort-order.ts
// ("Coalesce sort bumps so bursts cannot make rows jump").
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes (Fire): Orca settles one store's sort epoch; here the engine sends a freshly sorted tree every
// 3 s poll (projects, workspaces and chats newest first, engine/fire_engine/orca_chat.py), so a "bump" is a tree
// whose order differs from the last one received, and "structural" is any list gaining or losing a row.
// Everything else is Orca's rule: a burst of bumps re-sorts once, SORT_SETTLE_MS after the last one; adds and
// removes re-sort at once. Only the order waits: every row's data (state, time, counts) is the newest tree's.
import type { OrcaTree, TreeChat, TreeProject, TreeWorkspace } from './orca-tree';

/** Orca's settle window. */
export const SORT_SETTLE_MS = 3_000;

/** Every ordered list in a tree, by a key naming its place, as row ids in order. */
export type TreeOrders = ReadonlyMap<string, readonly string[]>;

export function treeOrders(tree: OrcaTree): TreeOrders {
  const out = new Map<string, string[]>();
  const walk = (workspace: TreeWorkspace) => {
    out.set(`chats:${workspace.id}`, workspace.chats.map((chat) => chat.sessionId));
    const children = workspace.children ?? [];
    out.set(`children:${workspace.id}`, children.map((child) => child.id));
    children.forEach(walk);
  };
  out.set('projects', tree.projects.map((project) => project.id));
  for (const project of tree.projects) {
    out.set(`workspaces:${project.id}`, project.workspaces.map((workspace) => workspace.id));
    project.workspaces.forEach(walk);
  }
  return out;
}

function sameRows(a: TreeOrders, b: TreeOrders): boolean {
  if (a.size !== b.size) return false;
  for (const [key, ids] of a) {
    const other = b.get(key);
    if (!other || other.length !== ids.length) return false;
    const set = new Set(other);
    if (ids.some((id) => !set.has(id))) return false;
  }
  return true;
}

function sameOrder(a: TreeOrders, b: TreeOrders): boolean {
  if (a.size !== b.size) return false;
  for (const [key, ids] of a) {
    const other = b.get(key);
    if (!other || other.length !== ids.length || ids.some((id, i) => other[i] !== id)) return false;
  }
  return true;
}

export type TreeSettleState = Readonly<{
  /** The order on screen. */
  settled: TreeOrders | null;
  /** The order of the last tree received. */
  latest: TreeOrders | null;
  /** When the pending burst settles; null when nothing is pending. */
  deadline: number | null;
}>;

export const INITIAL_TREE_SETTLE: TreeSettleState = { settled: null, latest: null, deadline: null };

/** A tree arrived (`incoming`) or the window ended (`deadline`). */
export function reduceTreeSettle(
  state: TreeSettleState,
  event: { kind: 'tree'; orders: TreeOrders } | { kind: 'deadline' },
  now: number,
): TreeSettleState {
  if (event.kind === 'deadline') {
    return state.deadline === null ? state : { settled: state.latest, latest: state.latest, deadline: null };
  }
  const incoming = event.orders;
  // The first tree, and any row added or removed, show at once (Orca: "adds/removes never wait out the window").
  if (!state.settled || !sameRows(state.settled, incoming)) return { settled: incoming, latest: incoming, deadline: null };
  // Back to the order on screen: nothing left to settle.
  if (sameOrder(state.settled, incoming)) return { settled: state.settled, latest: incoming, deadline: null };
  // A bump: the window restarts; the same pending order again leaves the deadline where it is.
  const bumped = !state.latest || !sameOrder(state.latest, incoming);
  return { settled: state.settled, latest: incoming, deadline: bumped ? now + SORT_SETTLE_MS : state.deadline };
}

function byOrder<T>(rows: readonly T[], idOf: (row: T) => string, order: readonly string[] | undefined): readonly T[] {
  if (!order) return rows;
  const rank = new Map(order.map((id, i) => [id, i]));
  return [...rows].sort((a, b) => (rank.get(idOf(a)) ?? Infinity) - (rank.get(idOf(b)) ?? Infinity));
}

/** The newest tree's rows in the settled order. */
export function applyTreeOrders(tree: OrcaTree, orders: TreeOrders | null): OrcaTree {
  if (!orders) return tree;
  const workspace = (w: TreeWorkspace): TreeWorkspace => ({
    ...w,
    chats: byOrder<TreeChat>(w.chats, (chat) => chat.sessionId, orders.get(`chats:${w.id}`)),
    ...(w.children
      ? { children: byOrder<TreeWorkspace>(w.children, (child) => child.id, orders.get(`children:${w.id}`)).map(workspace) }
      : {}),
  });
  const project = (p: TreeProject): TreeProject => ({
    ...p,
    workspaces: byOrder<TreeWorkspace>(p.workspaces, (w) => w.id, orders.get(`workspaces:${p.id}`)).map(workspace),
  });
  return { ...tree, projects: byOrder<TreeProject>(tree.projects, (p) => p.id, orders.get('projects')).map(project) };
}
