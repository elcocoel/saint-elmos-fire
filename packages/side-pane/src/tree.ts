import { readField } from './list-with-details';

export type TreeIcon = 'folder' | 'folder-open' | 'file' | 'collapse' | 'refresh' | 'more'
  | 'filter' | 'search' | 'clear' | 'add' | 'user' | 'message' | 'tool' | 'branch';

export type TreeRow<T> = {
  node: T; key: string; parent: string; depth: number; branch: boolean; open: boolean;
  childState?: 'loading' | 'ready' | 'empty' | 'unavailable';
};

export function treeIndex<T>(nodes: readonly T[], keyOf: (node: T) => string, parentOf: (node: T) => string) {
  const index = new Map<string, T[]>();
  const seen = new Set<string>();
  for (const node of nodes) {
    const key = keyOf(node);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const parent = parentOf(node);
    const siblings = index.get(parent) ?? [];
    siblings.push(node);
    index.set(parent, siblings);
  }
  return index;
}

export function treeRows<T>(root: string, children: (key: string) => readonly T[] | null | undefined,
  keyOf: (node: T) => string, isBranch: (node: T) => boolean, expanded: Iterable<string>,
  show: (node: T) => boolean = () => true, compare?: (a: T, b: T) => number): TreeRow<T>[] {
  const rows: TreeRow<T>[] = [];
  const opened = new Set(expanded);
  const seen = new Set([root]);
  const siblings = (nodes: readonly T[] | null | undefined) => {
    const available = (nodes ?? []).filter(show);
    return compare ? available.sort(compare) : available;
  };
  const pending = [{ parent: root, depth: 0, siblings: siblings(children(root)), position: 0 }];
  while (pending.length) {
    const level = pending[pending.length - 1];
    const node = level.siblings[level.position++];
    if (node === undefined) {
      pending.pop();
      continue;
    }
    const key = keyOf(node);
    if (seen.has(key)) continue;
    seen.add(key);
    const branch = isBranch(node);
    const open = branch && opened.has(key);
    const row: TreeRow<T> = { node, key, parent: level.parent, depth: level.depth, branch, open };
    rows.push(row);
    if (!open) continue;
    const child = children(key);
    row.childState = child === null ? 'unavailable' : child === undefined ? 'loading' : child.length ? 'ready' : 'empty';
    if (child?.length) pending.push({ parent: key, depth: level.depth + 1, siblings: siblings(child), position: 0 });
  }
  return rows;
}

export function treeKey<T>(rows: readonly TreeRow<T>[], id: string, key: string,
  { enterChild = true }: { enterChild?: boolean } = {}): { focus?: string; toggle?: string } | undefined {
  const index = rows.findIndex(row => row.key === id);
  if (index < 0) return;
  const row = rows[index];
  if (key === 'ArrowRight' && row.branch) {
    if (!row.open) return { toggle: row.key };
    if (enterChild) return { focus: rows[index + 1]?.parent === id ? rows[index + 1].key : undefined };
  }
  if (key === 'ArrowLeft') return row.open ? { toggle: row.key } : { focus: row.parent };
  if (key === 'ArrowUp' || key === 'ArrowDown') return { focus: rows[index + (key === 'ArrowDown' ? 1 : -1)]?.key };
  if (key === 'Home') return { focus: rows[0]?.key };
  if (key === 'End') return { focus: rows.at(-1)?.key };
}

export type TreeActionSpec = {
  id: string; label: string; plural?: string; slots: readonly string[]; command?: string;
};
export type TreeStates = {
  empty: string; emptyBranch: string; unavailableBranch?: string; noMatches: string;
  unavailable: string; loading: string; noRoot: string;
};

export function actionsAt<A extends TreeActionSpec, T>(actions: readonly A[], slot: string,
  resolve: (action: A) => T | undefined): T[] {
  return actions.flatMap(action => {
    const item = action.slots.includes(slot) && resolve(action);
    return item ? [item] : [];
  });
}

export type TreePredicate = { field: string; equals: string | boolean } | { field: string; notEquals: string | boolean } | { field: string; present: boolean };
export type TreeWorldNode = { ref: { home: string; kind: string; id: string }; entity: Record<string, unknown> };

export function matchesTreeNode(node: TreeWorldNode, conditions: readonly TreePredicate[] = []) {
  return conditions.every(condition => {
    const value = readField(node.entity, condition.field);
    if ('equals' in condition) return value === condition.equals;
    if ('notEquals' in condition) return value !== condition.notEquals;
    return (typeof value === 'string' && value.length > 0) === condition.present;
  });
}

/** A filtered-out node cannot hide a matching descendant. Keep its nearest visible ancestor. */
export function projectTree<T>(nodes: readonly T[], keyOf: (node: T) => string, parentOf: (node: T) => string,
  visible: (node: T) => boolean) {
  const all = new Map(nodes.map(node => [keyOf(node), node]));
  const showing = nodes.filter(visible);
  const keys = new Set(showing.map(keyOf));
  return treeIndex(showing, keyOf, node => {
    let parent = parentOf(node);
    const visited = new Set([keyOf(node)]);
    while (parent && !keys.has(parent) && !visited.has(parent)) {
      visited.add(parent);
      const ancestor = all.get(parent);
      parent = ancestor ? parentOf(ancestor) : '';
    }
    return visited.has(parent) ? '' : parent;
  });
}
