// fire host file: chats laid out each in its own pane, every
// pane the same size, for panes.arrange (FireSurface.tsx): "open a hundred panes" as a grid, not a hundred halvings.
// A grid is built columns first, the way one comes out in Orca.
// Pure: it builds the split store's state (Orca's split model, @elmo/transcript/orca/store/split-model) from ids.
import type { SplitState } from '@elmo/transcript/orca/store/split-model';
import type { TabGroupLayoutNode, TabGroupSplitDirection } from '@elmo/transcript/orca/shared/tab-types';

export type PaneShape = 'grid' | 'columns' | 'rows';

/** Leaves split in half again and again, each half's share by how many it holds, so every leaf is the same size. */
function even(nodes: readonly TabGroupLayoutNode[], direction: TabGroupSplitDirection, weights: readonly number[]): { node: TabGroupLayoutNode; weight: number } {
  if (nodes.length === 1) return { node: nodes[0]!, weight: weights[0]! };
  const half = Math.ceil(nodes.length / 2);
  const first = even(nodes.slice(0, half), direction, weights.slice(0, half));
  const second = even(nodes.slice(half), direction, weights.slice(half));
  const weight = first.weight + second.weight;
  return { node: { type: 'split', direction, first: first.node, second: second.node, ratio: first.weight / weight }, weight };
}

/** Columns and rows for `count` panes: as square as the window allows, wider than tall (a Mac's screen). */
export function gridSize(count: number): { columns: number; rows: number } {
  const columns = Math.ceil(Math.sqrt(count));
  return { columns, rows: Math.ceil(count / columns) };
}

/** The split state that shows `ids`, one chat per pane, the first focused. `newId` names each pane. */
export function arrangePanes(ids: readonly string[], shape: PaneShape, newId: () => string): SplitState {
  if (!ids.length) return { groups: {}, layout: null, focusedGroupId: null };
  const groups: Record<string, SplitState['groups'][string]> = {};
  const leaves = ids.map((tab) => {
    const id = newId();
    groups[id] = { id, activeTabId: tab, tabOrder: [tab], recentTabIds: [tab] };
    return { type: 'leaf', groupId: id } as const;
  });
  let layout: TabGroupLayoutNode;
  if (shape === 'columns') layout = even(leaves, 'horizontal', leaves.map(() => 1)).node;
  else if (shape === 'rows') layout = even(leaves, 'vertical', leaves.map(() => 1)).node;
  else {
    // Columns first, as a grid comes out in Orca (split right, then split each column down): the lines between the
    // columns run the window's height and each column's lines between its panes move on their own. Panes still read
    // left to right, then down: pane i sits in column i % columns.
    const { columns } = gridSize(ids.length);
    const lines: TabGroupLayoutNode[] = [];
    for (let column = 0; column < columns && column < leaves.length; column += 1) {
      const panes = leaves.filter((_, i) => i % columns === column);
      lines.push(even(panes, 'vertical', panes.map(() => 1)).node);
    }
    layout = even(lines, 'horizontal', lines.map(() => 1)).node;
  }
  return { groups, layout, focusedGroupId: leaves[0]!.groupId };
}

/** Which chats panes.arrange lays out, by Orca's rule that a pane holds only its workspace's tabs (split-store.ts).
 *  "all" keeps the shown workspace's chats (a chat with no known workspace stays). Named chats in one workspace give that
 *  workspace, to be shown first; named chats in several give each workspace's chats, and nothing is laid out. */
export type ArrangeScope<C> =
  | { kind: 'one'; chats: C[]; workspace: string | null }
  | { kind: 'several'; byWorkspace: { workspace: string; chats: C[] }[] };
export function arrangeScope<C extends { sessionId: string }>(
  chats: readonly C[], all: boolean, shown: string | null, workspaceOf: (id: string) => string | null,
): ArrangeScope<C> {
  if (all) {
    return { kind: 'one', workspace: shown, chats: chats.filter((chat) => !shown || (workspaceOf(chat.sessionId) ?? shown) === shown) };
  }
  const byWorkspace = new Map<string, C[]>();
  for (const chat of chats) {
    const id = workspaceOf(chat.sessionId);
    if (id) byWorkspace.set(id, [...(byWorkspace.get(id) ?? []), chat]);
  }
  if (byWorkspace.size > 1) return { kind: 'several', byWorkspace: [...byWorkspace].map(([workspace, of]) => ({ workspace, chats: of })) };
  return { kind: 'one', chats: [...chats], workspace: [...byWorkspace.keys()][0] ?? shown };
}
