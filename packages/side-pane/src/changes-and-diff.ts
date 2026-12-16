import { readField, type ListCommand, type ListEntity } from './list-with-details';

type Scalar = string | boolean | number | null;
type Origin = 'entity' | 'row' | 'group' | 'hunk' | 'lines' | 'input' | 'summary' | 'result' | 'commit' | 'comparison' | 'commitFile' | 'page';
type Source = { from: Origin; field: string };
type Predicate = { source: Source } & ({ in: readonly Scalar[] } | { greaterThan: number } | { present: boolean } | { maxItems: number });
type Value = Source | { literal: Scalar } | { test: Predicate };
export type ChangeSlot = 'workspace' | 'workspace-menu' | 'group' | 'file' | 'file-menu' | 'selection' | 'hunk' | 'lines'
  | 'history-graph' | 'history-commit' | 'history-diff' | 'history-action' | 'history-link';
export const isChangeRead = (slot: ChangeSlot) => slot === 'selection' || (slot.startsWith('history-') && slot !== 'history-action');
type ChangeAction = {
  id: string;
  label: string;
  command: string;
  slot: ChangeSlot;
  target: 'workspace' | 'entity';
  icon?: 'add' | 'remove' | 'undo' | 'fetch' | 'pull' | 'push';
  arguments?: Record<string, Value>;
  when?: readonly Predicate[];
  enabledWhen?: readonly Predicate[];
  members?: readonly Predicate[];
  success?: Predicate;
  input?: { id: string; label: string };
  link?: string;
};
export type ChangeDisplay = { label: string; field: string; mark?: boolean; format: 'text' | 'branch' | 'revision' | 'upstream' | 'ahead' | 'behind' };
type Status = { label: string; mark: string; tone: 'add' | 'remove' | 'change' | 'neutral' };
type Group = { id: string; label: string; areas: readonly string[] };
type Diff = { action: string; before: string; after: string; label: string; selectionVersion?: string; when?: readonly Predicate[] };
export type RevisionDisplay = {
  format: 'short-hash';
  length: number;
  copyLabel: string;
  parentsLabel: string;
  copyParentLabel: string;
};
export type HistoryColors = {
  currentRef: string;
  remoteRef: string;
  baseRef: string;
  palette: Readonly<Record<string, readonly [light: string, dark: string]>>;
};
export type HistoryDescription = {
  title: string;
  family: string;
  entity: string;
  workspace: string;
  items: string;
  hasMore: string;
  head: string;
  row: { id: string; parents: string; subject: string; message: string; author: string; time: string;
    references: string; refId: string; refName: string };
  files: { action: string; items: string; path: string; oldPath: string; status: string; added: string; removed: string };
  diff: Diff;
  graph: { action: string; scope: string; compareLabel?: string; copyMessageLabel?: string; draft?: { label: string; prompt: string; unavailable: string }; colors?: HistoryColors; page?: { token: string; label: string }; revisions?: RevisionDisplay };
  refresh: string;
  refsHelp: { label: string; text: string };
  allChanges: string;
  empty: string;
  emptyFiles: string;
  unavailable: string;
  filesUnavailable: string;
};
export type ChangesDescription = {
  version: 1;
  kind: 'changes-and-diff';
  home: string;
  section: string;
  families: readonly string[];
  header: { title: string; scope: ChangeDisplay; revision?: ChangeDisplay; summary?: readonly ChangeDisplay[];
    input?: { id: string; label: string; action: string } };
  collections: readonly [{
    family: string;
    entity: string;
    workspace: string;
    workspaceKind?: 'worktree' | 'folder';
    order?: 'source';
    items: string;
    row: { path: string; pathMark?: boolean; priorPath?: string; area: string; status: string; statuses: Record<string, Status>;
      added?: string; removed?: string };
    groups: readonly Group[];
  }];
  diff: Diff;
  history?: HistoryDescription;
  actions: readonly ChangeAction[];
  states: Record<'loading' | 'empty' | 'unavailable' | 'diffLoading' | 'noDiff' | 'actionFailed', string>;
};

export type ChangeRow = {
  key: string;
  path: string;
  priorPath?: string;
  status?: Status;
  added?: number;
  removed?: number;
  data: unknown;
};
export type ChangeGroup = Group & { rows: ChangeRow[] };
type Ref = ListEntity['ref'];
type Context = { workspace: Ref; entity: unknown; ref?: Ref; row?: ChangeRow; group?: ChangeGroup;
  hunk?: unknown; lines?: unknown; input?: Record<string, string>; summary?: Record<string, number>;
  commit?: unknown; comparison?: unknown; commitFile?: unknown; page?: { skip: number; token: string } };
export type BoundChangeAction = {
  action: ChangeAction;
  target: Ref;
  arguments: Record<string, Scalar | string[]>;
  confirm: boolean;
  enabled: boolean;
};

export async function changesJson<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, init);
  if (!response.ok) throw new Error('Unavailable');
  return response.json();
}

export async function invokeChange({ action, target, arguments: args }: BoundChangeAction, signal?: AbortSignal) {
  const answer = await changesJson<{ ok: boolean; result?: { view?: unknown } }>('/api/commands', {
    signal,
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ operation: 'invoke', action: action.command, target, arguments: args }),
  });
  const result = answer.result?.view;
  if (!answer.ok || !matchesChangePredicates(action.success && [action.success], { result })) throw new Error('Unavailable');
  return result;
}

const count = (value: unknown) => typeof value === 'number' && value >= 0 && Number.isSafeInteger(value) ? value : undefined;

export function relativePath(value: unknown) {
  // Keep the exact path for the command. Machine-rooted paths never belong to a change row.
  return typeof value === 'string' && value && !/^(?:[a-z]:[\\/]|[\\/]|file:)/i.test(value) ? value : undefined;
}

export function arrangeChanges(spec: ChangesDescription, entity: unknown): ChangeGroup[] {
  const collection = spec.collections[0];
  const items = readField(entity, collection.items);
  const source = collection.row;
  const groups = collection.groups.map(group => ({ ...group, rows: [] as ChangeRow[] }));
  const seen = new Set<string>();
  if (!Array.isArray(items)) return groups;
  for (const data of items) {
    const path = relativePath(readField(data, source.path));
    const area = readField(data, source.area);
    if (!path || typeof area !== 'string') continue;
    const group = groups.find(group => group.areas.includes(area));
    const key = JSON.stringify([area, path]);
    if (!group || seen.has(key)) continue;
    seen.add(key);
    const status = readField(data, source.status);
    group.rows.push({
      key, path, data,
      priorPath: relativePath(readField(data, source.priorPath)),
      status: typeof status === 'string' && Object.hasOwn(source.statuses, status) ? source.statuses[status] : undefined,
      added: count(readField(data, source.added)),
      removed: count(readField(data, source.removed)),
    });
  }
  if (!collection.order) {
    for (const { rows } of groups) rows.sort((a, b) => a.path.localeCompare(b.path, undefined, { numeric: true }));
  }
  return groups;
}

export function matchesChangePredicates(predicates: readonly Predicate[] | undefined, sources: Partial<Record<Origin, unknown>>) {
  return predicates?.every(predicate => {
    const value = readField(sources[predicate.source.from], predicate.source.field);
    if ('in' in predicate) return predicate.in.some(option => option === (value ?? null));
    if ('greaterThan' in predicate) return typeof value === 'number' && value > predicate.greaterThan;
    if ('maxItems' in predicate) return Array.isArray(value) && value.length <= predicate.maxItems;
    const present = Array.isArray(value) ? value.length > 0 : value !== undefined && value !== null && value !== '';
    return predicate.present === present;
  }) ?? true;
}

export function bindChangeAction(spec: ChangesDescription, action: ChangeAction, catalogue: readonly ListCommand[],
                                 context: Context): BoundChangeAction | undefined {
  const command = catalogue.find(c => c.name === action.command);
  const target = action.target === 'workspace' ? context.workspace : context.ref;
  if (!command || !target || target.home !== spec.home || target.kind !== command.target
      || command.support.state !== 'supported' || command.subscribe || !spec.families.includes(command.family)
      || (command.effect === 'read') !== isChangeRead(action.slot)
      || (command.effect === 'destructive' && command.confirm !== 'human')) return;

  const { entity, summary, group, row, hunk, lines, input, commit, comparison, commitFile, page } = context;
  const members = group?.rows.filter(row => matchesChangePredicates(action.members, { entity, summary, row: row.data }));
  const sources: Partial<Record<Origin, unknown>> = { entity, summary, input, row: row?.data, hunk, lines, commit, comparison, commitFile, page,
    group: group && { id: group.id, count: members?.length, paths: [...new Set(members?.map(row => row.path))] } };
  if (!matchesChangePredicates(action.when, sources)) return;
  const args: BoundChangeAction['arguments'] = {};
  for (const [key, source] of Object.entries(action.arguments ?? {})) {
    const value = 'literal' in source ? source.literal : 'test' in source ? matchesChangePredicates([source.test], sources)
      : readField(sources[source.from], source.field);
    if (value === undefined) continue;
    if (value === null || typeof value === 'string' || typeof value === 'boolean' || typeof value === 'number'
        || (Array.isArray(value) && value.every(item => typeof item === 'string'))) args[key] = value;
    else return;
  }
  return { action, target, arguments: args, confirm: command.confirm === 'human',
    enabled: matchesChangePredicates(action.enabledWhen, sources) };
}
