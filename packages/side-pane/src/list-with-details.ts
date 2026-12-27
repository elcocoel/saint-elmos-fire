import { agentIconName } from '@elmo/ui/orca/components/agent/AgentIcon';
import { workspaceFolderName } from '@elmo/ui/WorkspaceFolderMark';
import type { HomeSectionViewProps } from './HomeSections';
import { invokeViewCommand } from './view-command';

type Choice = { id: string; label: string };
type Value = string | number | boolean;
type Format = 'text' | 'mark' | 'project' | 'provider' | 'workspace-name' | 'workspace-project' | 'location' | 'folder-mark' | 'time' | 'date' | 'relative-time' | 'relative-time-long' | 'relative-time-compact' | 'text-list' | 'count' | 'boolean';
type Field = { field: string; fallback?: string };
type DisplayOptions = { suffix?: string; labels?: { true: string; false: string }; empty?: string; when?: Condition;
  mark?: boolean; showLabel?: boolean; trimPrefix?: string; values?: Readonly<Record<string, string>> };
export type Display = Field & DisplayOptions & { label: string; format: Format };
type RowWorkspace = { field: string; branch?: string; current: string; folderCurrent?: string; unavailable: string };
type ScopeSettings = { field: string; aliases?: string; host?: string; exact?: boolean;
  useStartWorkspace?: boolean; workspaceTitle?: string; options: readonly (Choice & { id: Scope })[];
  /** The engine narrows the records to the scope's paths (`scopePath`); the list still filters them itself. */
  server?: boolean };
type TextBlock = Choice & { mark?: boolean; kind: 'text'; field?: string; fallbackRole?: string; empty?: string;
  copy?: { label: string; success: string; failure: string } };
type MessageBlock = Choice & { kind: 'messages'; field: string; role: string; text: string; roles: Record<string, string>;
  limit?: number; omitTitleFor?: string; author?: string; empty?: string; when?: readonly Condition[] };
export type RecordsBlock = Choice & {
  kind: 'records'; command: string; items: string; key: string; title: string;
  titleFallback?: string; leading?: Display; layout?: 'line';
  disclosure?: { text?: string; fields?: readonly Display[]; firstOpen?: boolean };
  fields: readonly Display[]; empty: string; unavailable: string; loading: string;
  /** A record opens that collection's own details (a run, in Runs). */
  opens?: string;
};
type DetailBlock = TextBlock | MessageBlock | RecordsBlock | (Choice & { kind: 'workspace' });
type LinkBlock = Choice & { kind: 'link'; field: string; fallback?: string };
type DetailRead = { command: string; when?: readonly Condition[] };
export type Tone = 'neutral' | 'positive' | 'warning' | 'danger' | 'active';
type RowDot = { field: string; tones: Readonly<Record<string, Tone>> };
type Badge = Choice & { when: Condition; tone?: Tone };
export type Scope = 'workspace' | 'project' | 'all';
type Group = Choice & { field?: string; format?: Format | 'project'; order?: readonly string[] };
type Sort = Choice & Field & { format: 'text' | 'time' | 'count'; direction: 'asc' | 'desc'; parent?: string };
type BindingTarget = { kind: 'none' | 'row' | 'workspace' | 'chat' } | { kind: 'reference'; entity: string; field: string };
type Condition = { field: string; in: readonly Value[] } | { field: string; absent: true } | { field: string; present: true } | { field: string; greaterThan: number };
export type FormOption = { label: string; value: string; preferred?: boolean };
type Facet = Choice & { field: string; all: string; tab?: string; values?: Readonly<Record<string, string>> };
export type OptionSource = ({ entity: string } | {
  /** A read command's answer, its rows at `items`. */
  command: string; items: string;
  /** What the command is told of the form: its argument, then the form's field. Asked once that field is filled. */
  send?: Readonly<Record<string, string>> }) & { label: string; value: string; preferred?: string; where?: { field: string; equals: Value };
  /** Only the rows that go with what the form's other fields say now: the row's field, then the form's. */
  match?: Readonly<Record<string, string>> };
export type FormField = Choice & { required?: boolean; default?: string; defaultField?: string; when?: Condition; help?: string;
  /** Sent with the form, not shown (the page's own time zone). */
  hidden?: true } & (
  { kind: 'text' | 'textarea' | 'checkbox' | 'time' | 'date' | 'clock' | 'timezone'; placeholder?: string } |
  { kind: 'select'; options?: readonly FormOption[]; source?: OptionSource; range?: { min: number; max: number }; menu?: boolean;
    /** A model: the message box's picker, with the field that is its effort in it. */
    presentation?: 'model'; effortField?: string }
);
export type FormArguments = Record<string, Value | null | Record<string, string>>;
export type FormPreview = {
  command: string; arguments: readonly string[]; required: readonly string[]; field: string; timezoneField?: string;
  label: string; loading: string; empty: string; unavailable: string;
};
export type ListActionForm = {
  submitLabel: string;
  /** Drawn by the shared automation form (ListCommandPageForm), the one Orca's own page has. */
  uses?: 'automation';
  /** The form's own name, where the button that opens it is shorter. */
  title?: string;
  fields: readonly FormField[];
  rowFields?: { field: string; argument: string };
  preview?: FormPreview;
  inline?: boolean;
  markdown?: boolean;
};
export type TerminalResultBinding = { handle: string; read: string; send: string; stop?: string };
export type ListAction = {
  id: string;
  label: string;
  command: string;
  icon?: 'open' | 'play' | 'chat' | 'handoff' | 'add' | 'pause' | 'edit' | 'stop' | 'delete';
  appearance?: 'primary';
  slot: 'header' | 'row' | 'row-menu' | 'detail' | 'choice';
  toggle?: string;
  headerText?: boolean;
  detailPosition?: { field: string; menu?: boolean } | { area: 'footer' };
  collection?: string;
  target: BindingTarget;
  arguments?: Record<string, { field: string } | { literal: Value | null }>;
  when?: readonly Condition[];
  /** Shown but greyed while this isn't so (Orca can't delete a bundled skill). */
  needs?: Condition;
  requiresWorkspace?: 'worktree' | 'folder';
  workspaceArgument?: string;
  dialog?: { id: string; submit: string };
  review?: { command: string };
  galleryOnly?: true;
  confirmContext?: { field: string; label: string };
  resultNotice?: { field: string; message: string };
  form?: ListActionForm;
  resultChat?: string;
  resultWorkspace?: string;
  closeSection?: boolean;
  choices?: { field: string; argument: string };
  browser?: { resultId?: string };
  success?: { field: string; equals: Value };
  terminal?: TerminalResultBinding;
  onResult: 'refresh' | 'open-chat' | 'open-workspace' | 'open-terminal' | 'open-browser';
};

type Collection = {
  id: string; family: string; entity: string; label?: string; search?: readonly string[];
  where?: readonly Condition[]; open?: string | readonly string[]; scope?: 'workspace' | 'chat';
  /** This collection's rows under these headings, when the header groups none. */
  group?: { field: string; order: readonly string[] };
  /** The order of this collection's rows, whatever the header's sort is. */
  sort?: Field & { format: 'text' | 'time' | 'count'; direction: 'asc' | 'desc' };
  recent?: { label: string; field: string; direction: 'asc' | 'desc'; limit: number };
  row: { title: string; titleMark?: boolean | Condition; fallback: string; excerpt?: string; meta?: readonly Display[]; metaSeparator?: 'dot'; metaLayout?: 'columns'; dot?: RowDot;
    workspace?: RowWorkspace; choice?: { field: string; label: string }; currentChat?: string; currentChatField?: string;
    titleSuffix?: Display };
};

export type ListWithDetailsDescription = {
  version: 1;
  home: string;
  section: string;
  kind: 'list-with-details';
  source?: string;
  families: readonly string[];
  header: {
    title: string;
    count?: { one: string; other: string };
    search?: { label: string; fields: readonly string[]; focus?: boolean; matchMarks?: boolean; server?: boolean;
      shortcuts?: { open: string; close: string; move: string; filter: string };
      quickActions?: { label: string; actions: readonly string[] };
      settings?: { label: string; items: readonly { label: string; destination: string; keywords?: string }[] };
      create?: { action: string; argument: string; label: string } };
    scope?: ScopeSettings;
    filter?: { label: string; all?: string; showLabel?: boolean; tabs?: boolean; presentOnly?: boolean } & (
      { field: string; query?: 'repo'; by?: never } & (
        { source: OptionSource; options?: never } | { options: readonly FormOption[]; source?: never }
      ) | { by: 'collection'; options: readonly FormOption[]; source?: never; field?: never; query?: never }
    );
    facets?: readonly Facet[];
    workspace?: { label: string; source: OptionSource };
    refresh?: string;
    group?: readonly Group[];
    fixedGroup?: { field: string; format?: Group['format'] | 'calendar-day'; order?: readonly string[]; unlabeled?: string };
    sort?: readonly Sort[];
    sortPlacement?: 'filters';
    /** A long list comes in pages of `size` (the first at once, more as it scrolls or as soon as a search, a sort
     * or a grouping needs all of them), each without the `omit` fields. */
    page?: { size: number; omit?: readonly string[] };
  };
  collections: readonly [Collection, ...Collection[]];
  supplement?: { entity: string; family: string; label: string; title: string; excerpt?: string;
    caption?: string; scope?: 'workspace'; action: string; startAction: string; chooseLabel: string; defaultLabel: string; unavailable: string };
  /** The section opens as a page over the chats (SectionPage.tsx) rather than in the side panel. */
  placement?: 'page';
  detail: { blocks: readonly (DetailBlock | LinkBlock)[]; groups?: readonly (Choice & { fields: readonly Display[] })[]; actions?: 'before'; initial?: 'first'; blocksFirst?: true; placement?: 'center';
    variants?: Record<string, { fields?: readonly Display[]; blocks: readonly DetailBlock[]; groups?: readonly (Choice & { fields: readonly Display[] })[] }>;
    fields?: readonly Display[]; fieldsLayout?: 'grid'; badges?: readonly Badge[];
    data?: DetailRead & { unavailable: string; alternatives?: readonly DetailRead[] };
    heading?: {
      mark?: string;
      attribution?: { author: string; verb: string; updated: string; updatedLabel: string };
      refresh?: string;
      link?: { field: string; fallback?: string; open: string; copy: { label: string; success: string; failure: string } };
    };
  };
  actions: readonly ListAction[];
  states: Record<'loading' | 'empty' | 'noMatches' | 'unavailable' | 'previewEmpty' | 'actionFailed', string> & { noChat?: string;
    /** What `unavailable` says for one of the engine's statuses (401: signed out). */
    byStatus?: Readonly<Record<string, string>> };
};

type Ref = { home: string; kind: string; id: string };
export type ListEntity = { ref: Ref; entity: Record<string, unknown> };
export type ListCommand = {
  name: string;
  family: string;
  target: string;
  effect: 'read' | 'write' | 'destructive';
  confirm: 'none' | 'human';
  support: { state: string };
  subscribe?: unknown;
};
export type BoundListAction = {
  binding: ListAction;
  target?: Ref;
  arguments: Record<string, Value | null>;
  confirm: boolean;
  waiting?: boolean;
  confirmContext?: string;
  formFields?: readonly FormField[];
  formDefaults?: Record<string, string>;
};

export type WorkspaceLocation = {
  id?: string;
  path: string;
  machine?: string;
  kind?: 'worktree' | 'folder';
  project: string;
  projectName: string;
  workspaceName: string;
  branch?: string | null;
};
type Context = Pick<HomeSectionViewProps, 'workspace' | 'workspaceLocations' | 'startWorkspace' | 'chatId'>;

export function readField(value: unknown, path?: string): unknown {
  if (!path) return undefined;
  return path.split('.').reduce<unknown>((object, key) => object && typeof object === 'object' && Object.hasOwn(object, key)
    ? (object as Record<string, unknown>)[key] : undefined, value);
}

export function humanText(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const text = value.trim();
  if (!text || /^(?:\{\s*"|\[\s*\{|file:\/|\/|[a-z]:\\)/i.test(text)
      || /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(text)) return undefined;
  return text;
}

const cleanPath = (path: string) => path.replaceAll('\\', '/').replace(/\/+$/, '') || '/';
const basename = (path: string) => cleanPath(path).split('/').pop() || undefined;
const hostId = (host: unknown) => typeof host === 'string' && host ? host : 'local';
const timeValue = (value: unknown) => typeof value === 'number' ? value : typeof value === 'string' ? Date.parse(value) : NaN;
const dateDisplay = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const dateOnly = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });
const calendarDay = new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
const relativeTime = new Intl.RelativeTimeFormat(undefined, { style: 'narrow' });
const relativeTimeLong = new Intl.RelativeTimeFormat(undefined, { style: 'long' });
const ageUnits = [['year', 525_600], ['month', 43_200], ['day', 1_440], ['hour', 60], ['minute', 1]] as const;
const compactAgeUnits = [['y', 525_600], ['mo', 43_200], ['w', 10_080], ['d', 1_440], ['h', 60], ['m', 1]] as const;

export function relativeAge(value: unknown, now: number, long = false): string | undefined {
  const at = timeValue(value);
  if (at <= 0 || !Number.isFinite(new Date(at).getTime())) return undefined;
  const minutes = Math.floor((now - at) / 60_000);
  const age = ageUnits.find(([, factor]) => minutes >= factor);
  return age ? (long ? relativeTimeLong : relativeTime).format(-Math.floor(minutes / age[1]), age[0]) : 'Just now';
}

function belongs(location: string, root: string) {
  const path = cleanPath(location);
  const base = cleanPath(root);
  return path === base || path.startsWith(base === '/' ? base : base + '/');
}

function locate(path: string, host: unknown, context: Context) {
  return context.workspaceLocations?.filter((location) => hostId(location.machine) === hostId(host) && belongs(path, location.path))
    .reduce<WorkspaceLocation | undefined>((best, match) => !best || match.path.length > best.path.length
      || match.path.length === best.path.length && match.id === context.workspace?.id ? match : best, undefined);
}

function workspaceMatch(data: unknown, spec: RowWorkspace, scope: ScopeSettings | undefined, context: Context) {
  const path = readField(data, spec.field);
  if (typeof path !== 'string' || !path) return undefined;

  const host = hostId(readField(data, scope?.host));
  const aliases = scope?.field === spec.field ? readField(data, scope.aliases) : undefined;
  const paths = [path, ...(Array.isArray(aliases) ? aliases.filter(value => typeof value === 'string') : [])];
  const match = paths.map(value => locate(value, host, context)).find(Boolean);
  return { path, paths, host, match };
}

export function workspaceDisplay(data: unknown, spec: RowWorkspace, scope: ScopeSettings | undefined, context: Context) {
  const location = workspaceMatch(data, spec, scope, context);
  if (!location) return undefined;
  const { path, paths, host, match } = location;
  const active = context.workspace;
  const activePath = active?.path;
  const current = !!activePath && hostId(active?.machine) === host && (match
    ? cleanPath(match.path) === cleanPath(activePath)
    : paths.some(value => belongs(value, activePath)));
  const compact = cleanPath(path).split('/').filter(value => value && !/^[a-z]:$/i.test(value))
    .slice(-2).map(humanText).filter(Boolean).join('/') || undefined;
  const label = humanText(match?.branch ?? (current ? active?.branch : undefined))
    ?? humanText(readField(data, spec.branch)) ?? humanText(match?.workspaceName) ?? compact;
  const currentLabel = match?.kind === 'folder' ? (spec.folderCurrent ?? spec.current) : spec.current;
  return { status: current ? currentLabel : match ? undefined : spec.unavailable, label, path: compact };
}

export function displayValue(data: unknown, field: Field & DisplayOptions & { format?: Format | 'project' },
                             context: Context, host?: unknown, now = Date.now()) {
  if (field.when && !matchesCondition(data, field.when)) return undefined;
  const value = readField(data, field.field) ?? readField(data, field.fallback);
  if (field.format === 'boolean') return typeof value === 'boolean' ? field.labels?.[value ? 'true' : 'false'] : field.empty;
  if (field.format === 'time' || field.format === 'date') {
    const date = new Date(timeValue(value));
    return Number.isFinite(date.getTime()) ? (field.format === 'date' ? dateOnly : dateDisplay).format(date) : field.empty;
  }
  if (field.format === 'text-list') {
    if (!Array.isArray(value)) return field.empty;
    const names = value.flatMap(item => humanText(item) ?? []).map(item => field.values && Object.hasOwn(field.values, item) ? field.values[item] : item);
    return names.length ? names.join(', ') : field.empty;
  }
  if (field.format === 'relative-time' || field.format === 'relative-time-long') {
    return relativeAge(value === 0 ? readField(data, field.fallback) : value, now, field.format === 'relative-time-long') ?? field.empty;
  }
  if (field.format === 'relative-time-compact') {
    const at = timeValue(value);
    if (at <= 0 || !Number.isFinite(new Date(at).getTime())) return field.empty;
    const minutes = Math.floor((now - at) / 60_000);
    const age = compactAgeUnits.find(([, factor]) => minutes >= factor);
    return age ? `${Math.floor(minutes / age[1])}${age[0]}` : 'now';
  }
  if (field.format === 'folder-mark') return typeof value === 'string' ? workspaceFolderName(value) : undefined;
  if (field.format === 'count') {
    if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
    return field.suffix ? `${value.toLocaleString()} ${field.suffix}` : value.toLocaleString();
  }
  if (field.format === 'location' || field.format === 'project') {
    if (typeof value !== 'string' || !value) return undefined;
    const location = locate(value, host, context);
    const name = field.format === 'location' ? location?.workspaceName : location?.projectName;
    return humanText(name) ?? humanText(basename(value));
  }
  if (field.format === 'workspace-name' || field.format === 'workspace-project') {
    const workspace = context.workspaceLocations?.find(location => location.id === value);
    return humanText(field.format === 'workspace-name' ? workspace?.workspaceName : workspace?.projectName);
  }
  const raw = humanText(value);
  const text = raw && field.trimPrefix && raw.startsWith(field.trimPrefix) ? raw.slice(field.trimPrefix.length) : raw;
  const named = text && field.values && Object.hasOwn(field.values, text) ? field.values[text] : text;
  return (named && field.format === 'provider' ? agentIconName(named) : named) ?? field.empty;
}

function scopeLocation(spec: ListWithDetailsDescription, context: Context) {
  return (context.workspace?.path ? context.workspace : undefined) ??
    (spec.header.scope?.useStartWorkspace && context.startWorkspace
      ? context.workspaceLocations?.find(location => location.id === context.startWorkspace) : undefined);
}

export function scopedListTitle(spec: ListWithDetailsDescription, context: Context, scope: Scope) {
  const template = spec.header.scope?.workspaceTitle;
  const active = scope === 'workspace' && template ? scopeLocation(spec, context) : undefined;
  const name = active?.path && (locate(active.path, active.machine, context)?.projectName ?? basename(active.path));
  return name && template ? template.replace('{workspace}', name) : spec.header.title;
}

export function scopePaths(spec: ListWithDetailsDescription, context: Context, scope: Scope): readonly { path: string; machine?: string }[] {
  const location = scopeLocation(spec, context);
  if (scope === 'all' || !spec.header.scope || !location?.path) return [];
  const { path, machine } = location;
  const active = locate(path, machine, context);
  if (scope === 'workspace' || !active) return [{ path, machine }];
  return context.workspaceLocations?.filter((location) => location.project === active.project) ?? [];
}

export function scopeOptions(spec: ListWithDetailsDescription, context: Context) {
  const active = scopeLocation(spec, context);
  return spec.header.scope?.options.filter(({ id }) => id === 'all' ||
    (id === 'workspace' ? !!active?.path : !!active?.path && !!locate(active.path, active.machine, context))) ?? [];
}

export const rowKey = ({ ref }: ListEntity) => JSON.stringify([ref.home, ref.kind, ref.id]);

export async function loadWorldOptions(home: string, source: OptionSource, signal: AbortSignal, form: Readonly<Record<string, string>> = {}): Promise<FormOption[]> {
  const read = optionRead(source, form);
  return read ? worldOptions(home, source, optionRows(home, source, await loadOptions(home, read, signal)), form) : [];
}

/** One read behind a field's choices. Fields with the same read share its answer. */
export type OptionRead = { entity: string } | { command: string; arguments: Record<string, string> };
export function optionRead(source: OptionSource, form: Readonly<Record<string, string>>): OptionRead | undefined {
  if (!('command' in source)) return { entity: source.entity };
  const args = Object.fromEntries(Object.entries(source.send ?? {}).map(([name, from]) => [name, form[from] ?? '']));
  return Object.values(args).every(Boolean) ? { command: source.command, arguments: args } : undefined;
}

export async function loadOptions(home: string, read: OptionRead, signal: AbortSignal): Promise<unknown> {
  if ('command' in read) return invokeViewCommand(read.command, undefined, read.arguments, signal);
  const response = await fetch('/api/world?' + new URLSearchParams({ home, kind: read.entity }), { signal });
  if (!response.ok) throw new Error('Unavailable');
  return response.json();
}

/** The rows in a read's answer; which of them a field offers is worldOptions'. */
export function optionRows(home: string, source: OptionSource, answer: unknown): ListEntity[] {
  const items = readField(answer, 'command' in source ? source.items : 'entities');
  if (!Array.isArray(items)) throw new Error('Unavailable');
  if ('command' in source) return items.map(entity => ({ ref: { home, kind: source.command, id: '' }, entity }));
  return (items as ListEntity[]).filter(({ ref }) => ref.home === home && ref.kind === source.entity);
}

export function worldOptions(home: string, source: OptionSource, rows: readonly ListEntity[], form: Readonly<Record<string, string>> = {}): FormOption[] {
  return rows.flatMap(({ entity }) => {
    if (Object.entries(source.match ?? {}).some(([field, from]) => (readField(entity, field) ?? '') !== (form[from] ?? '')) ||
      source.where && readField(entity, source.where.field) !== source.where.equals) return [];
    const label = humanText(readField(entity, source.label));
    const value = readField(entity, source.value);
    const preferred = source.preferred && readField(entity, source.preferred) === true;
    return label && typeof value === 'string' && value ? [{ label, value, ...(preferred ? { preferred: true } : {}) }] : [];
  });
}

/** Siblings enter newest-first, when the first activity in their subtree is visited. */
function threadedRows(ordered: readonly ListEntity[], parentField: string, depths: Map<string, number>) {
  const byId = new Map(ordered.map(row => [row.ref.id, row]));
  const inserted = new Set<ListEntity>();
  const children = new Map<ListEntity | undefined, ListEntity[]>();
  for (const row of ordered) {
    const lineage = new Set<ListEntity>();
    let parent: ListEntity | undefined = row;
    while (parent && !inserted.has(parent) && !lineage.has(parent)) {
      lineage.add(parent);
      const parentId = readField(parent.entity, parentField);
      parent = typeof parentId === 'string' ? byId.get(parentId) : undefined;
    }
    if (parent && lineage.has(parent)) parent = undefined;
    for (const ancestor of [...lineage].reverse()) {
      const siblings = children.get(parent) ?? [];
      siblings.push(ancestor);
      children.set(parent, siblings);
      inserted.add(ancestor);
      parent = ancestor;
    }
  }
  const result: ListEntity[] = [];
  const pending = [{rows: children.get(undefined) ?? [], index: 0}];
  while (pending.length) {
    const level = pending[pending.length - 1];
    const row = level.rows[level.index++];
    if (!row) { pending.pop(); continue; }
    result.push(row);
    depths.set(rowKey(row), pending.length - 1);
    const forks = children.get(row);
    if (forks) pending.push({rows: forks, index: 0});
  }
  return result;
}

export function arrangeList(spec: ListWithDetailsDescription, context: Context, rows: readonly ListEntity[], options: {
  scope: Scope; query: string; group?: string; sort?: string; filter?: string; now?: number;
  facets?: Readonly<Record<string, string>>;
}) {
  const { scope, query } = options;
  const roots = scopePaths(spec, context, scope);
  const scopeSpec = spec.header.scope;
  const scoped = rows.filter((row) => {
    const collection = spec.collections.find(item => item.entity === row.ref.kind);
    if (!collection || collection.where?.some(condition => !matchesCondition(row.entity, condition))) return false;
    const filter = spec.header.filter;
    if (options.filter && filter && !filter.query) {
      const value = filter.by === 'collection' ? collection.id : readField(row.entity, filter.field);
      if (value !== options.filter) return false;
    }
    if (scope === 'all' || !scopeSpec) return true;
    const host = readField(row.entity, scopeSpec.host);
    const aliases = readField(row.entity, scopeSpec.aliases);
    const paths = [readField(row.entity, scopeSpec.field), ...(Array.isArray(aliases) ? aliases : [])];
    return roots.some((root) => (!scopeSpec.host || hostId(root.machine) === hostId(host))
      && paths.some((path) => typeof path === 'string' && (scopeSpec.exact && scope === 'workspace'
        ? cleanPath(path) === cleanPath(root.path) : belongs(path, root.path))));
  });
  const facetEntries = (entity: ListEntity['entity'], field: string) => {
    const value = readField(entity, field);
    return (Array.isArray(value) ? value : [value]).filter((item): item is string => typeof item === 'string' && !!item.trim());
  };
  const facets = (spec.header.facets ?? []).filter(facet => !facet.tab || facet.tab === options.filter).map(facet => {
    const values = new Set(scoped.flatMap(({ entity }) => facetEntries(entity, facet.field)));
    const selected = options.facets?.[facet.id] ?? '';
    const choices = [...values].map(value => ({ label: facet.values && Object.hasOwn(facet.values, value) ? facet.values[value] : value, value }))
      .sort((a, b) => a.label.localeCompare(b.label));
    return { ...facet, value: values.has(selected) ? selected : '', choices: [{ label: facet.all, value: '' }, ...choices] };
  });
  const terms = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  const matches = scoped.filter(({ ref, entity }) => {
    if (facets.some(facet => facet.value && !facetEntries(entity, facet.field).includes(facet.value))) return false;
    if (!terms.length || spec.header.search?.server) return true;
    const collection = spec.collections.find(item => item.entity === ref.kind);
    const fields = collection?.search ?? spec.header.search?.fields ?? [];
    const values = fields.map(path => readField(entity, path));
    if (collection?.row.titleSuffix) values.push(displayValue(entity, collection.row.titleSuffix, context));
    if (spec.header.search?.matchMarks) {
      values.push(...(collection?.row.meta ?? []).map(field => displayValue(entity, field, context)));
    }
    return terms.every(term => values.some(value => typeof value === 'string' && value.toLocaleLowerCase().includes(term)));
  });
  const sort = spec.header.sort?.find(item => item.id === options.sort);
  if (sort) matches.sort(byField(sort));
  const chosen = spec.header.fixedGroup ?? spec.header.group?.find(item => item.id === options.group);
  const today = new Date(options.now ?? Date.now()).toDateString();
  const byGroup = new Map<string, { id: string; label: string; rows: ListEntity[] }>();
  for (const row of matches) {
    const collection = spec.collections.find(item => item.entity === row.ref.kind);
    const group: typeof chosen = chosen ?? collection?.group;
    const field = group?.field;
    const host = readField(row.entity, scopeSpec?.host);
    const raw = readField(row.entity, field);
    const location = group?.format === 'project' && typeof raw === 'string' ? locate(raw, host, context) : undefined;
    const date = group?.format === 'calendar-day' ? new Date(timeValue(raw)) : undefined;
    const label = date ? Number.isFinite(+date) ? date.toDateString() === today ? 'Today' : calendarDay.format(date) : 'Other'
      : field && group ? displayValue(row.entity, { field, format: group.format === 'calendar-day' ? undefined : group.format }, context, host) ?? 'Other'
      : collection?.label ?? '';
    const id = location?.project ?? (field ? label : collection?.label ? collection.id : '');
    if (!byGroup.has(id)) byGroup.set(id, { id, label, rows: [] });
    byGroup.get(id)!.rows.push(row);
  }
  const groups = [...byGroup.values()];
  const order = chosen ? chosen.order : spec.collections.flatMap(item => item.group?.order ?? []);
  if (order?.length) {
    const rank = (label: string) => { const index = order.indexOf(label); return index === -1 ? Infinity : index; };
    groups.sort((a, b) => rank(a.label) - rank(b.label));
  } else if (spec.collections.length > 1) {
    groups.sort((a, b) => spec.collections.findIndex(item => item.id === a.id) - spec.collections.findIndex(item => item.id === b.id));
  }
  for (const band of groups) {
    const own = spec.collections.find(item => item.id === band.id || item.group && item.entity === band.rows[0].ref.kind)?.sort;
    if (own) band.rows.sort(byField(own));
    if (band.label === spec.header.fixedGroup?.unlabeled) band.label = '';
    if (spec.placement === 'page' && spec.header.filter?.by === 'collection' && band.id === options.filter) band.label = ''; // its tab says it
    const recent = terms.length === 0 && spec.collections.find(item => item.id === band.id)?.recent;
    if (recent) {
      const rank = (row: ListEntity) => {
        const value = readField(row.entity, recent.field);
        return typeof value === 'number' ? value * (recent.direction === 'desc' ? -1 : 1) : Infinity;
      };
      band.rows = band.rows.sort((a, b) => rank(a) - rank(b)).slice(0, recent.limit);
      band.label = recent.label;
    }
  }
  const depths = sort?.parent && !terms.length ? new Map<string, number>() : undefined;
  if (depths && sort?.parent) {
    for (const band of groups) band.rows = threadedRows(band.rows, sort.parent, depths);
  }
  return { groups, facets, depths, count: matches.length, state: !matches.length
    ? scoped.length || spec.header.search?.server && terms.length ? 'noMatches' : 'empty'
    : undefined } as const;
}

function byField(sort: Field & { format: 'text' | 'time' | 'count'; direction: 'asc' | 'desc' }) {
  const valueOf = (row: ListEntity) => {
    const value = readField(row.entity, sort.field) ?? readField(row.entity, sort.fallback);
    if (sort.format === 'time') return timeValue(value);
    return typeof value === 'number' || typeof value === 'string' ? value : undefined;
  };
  const missing = (value: string | number | undefined) => value === undefined || typeof value === 'number' && !Number.isFinite(value);
  return (a: ListEntity, b: ListEntity) => {
    const left = valueOf(a), right = valueOf(b);
    if (missing(left) || missing(right)) return Number(missing(left)) - Number(missing(right));
    const diff = typeof left === 'number' && typeof right === 'number'
      ? left - right : String(left).localeCompare(String(right), undefined, { numeric: true });
    return diff * (sort.direction === 'desc' ? -1 : 1);
  };
}

export function matchesCondition(entity: unknown, predicate: Condition) {
  const value = readField(entity, predicate.field);
  if ('greaterThan' in predicate) return typeof value === 'number' && value > predicate.greaterThan;
  if ('present' in predicate) return value != null;
  return 'absent' in predicate ? value == null : predicate.in.includes(value as Value);
}

export function webLink(value: unknown): string | undefined {
  if (typeof value !== 'string') return;
  try {
    const url = new URL(value);
    if ((url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password) return url.href;
  } catch {
    return;
  }
}

function recordFormFields(value: unknown): FormField[] | undefined {
  if (!Array.isArray(value)) return;
  const fields: FormField[] = [];
  const ids = new Set<string>();
  for (const item of value) {
    const { id, kind, label, options, required } = item ?? {};
    if (typeof id !== 'string' || !/^[A-Za-z][A-Za-z0-9_-]*$/.test(id) || ids.has(id)
        || typeof label !== 'string' || !label.trim()) return;
    const initial = typeof item.default === 'string' ? item.default : undefined;
    const common = { id, label, required: required === true, default: initial };
    if (kind === 'text' || kind === 'time') fields.push({ ...common, kind });
    else if (kind === 'select' && Array.isArray(options) && options.every(option =>
      typeof option?.label === 'string' && typeof option?.value === 'string')) {
      fields.push({ ...common, kind, options });
    } else return;
    ids.add(id);
  }
  return fields;
}

export function resolveListAction(spec: ListWithDetailsDescription, binding: ListAction, catalog: readonly ListCommand[],
                                  row?: ListEntity, context?: Context): BoundListAction | undefined {
  const command = catalog.find(({ name }) => name === binding.command);
  if (!command || command.support.state !== 'supported' || command.subscribe || !spec.families.includes(command.family)) return;
  if (binding.collection && spec.collections.find(item => item.id === binding.collection)?.entity !== row?.ref.kind) return;
  if (binding.form?.preview && !catalog.some(entry => entry.name === binding.form?.preview?.command
      && entry.effect === 'read' && entry.target === command.target && entry.support.state === 'supported' && !entry.subscribe
      && spec.families.includes(entry.family))) return;
  if (binding.review && (command.confirm !== 'human' || !catalog.some(entry =>
    entry.name === binding.review?.command && entry.target === command.target && entry.effect === 'read'
    && !entry.subscribe && entry.support.state === 'supported' && spec.families.includes(entry.family)))) return;
  if (binding.form && (command.effect !== 'write' || command.confirm !== (binding.form.inline ? 'human' : 'none'))) return;
  if (binding.dialog) {
    const submit = catalog.find(({ name }) => name === binding.dialog?.submit);
    if (!submit || submit.support.state !== 'supported' || submit.subscribe || !spec.families.includes(submit.family)
        || submit.effect !== 'write' || submit.confirm !== 'none' || submit.target !== command.target) return;
  }
  if (binding.terminal) {
    const { read, send, stop } = binding.terminal;
    const available = (name: string, effect: ListCommand['effect'], confirm: ListCommand['confirm']) =>
      catalog.some(entry => entry.name === name && entry.target === 'terminal' && entry.effect === effect
        && entry.confirm === confirm && !entry.subscribe && spec.families.includes(entry.family)
        && entry.support.state === 'supported');
    if (!available(read, 'read', 'none') || !available(send, 'write', 'none')
      || (stop && !available(stop, 'destructive', 'human'))) return;
  }
  if (binding.when?.some(predicate => !matchesCondition(row?.entity, predicate))) return;
  const workspace = spec.collections.find(item => item.entity === row?.ref.kind)?.row.workspace;
  const location = workspace && context && (binding.requiresWorkspace || binding.workspaceArgument)
    ? workspaceMatch(row?.entity, workspace, spec.header.scope, context)?.match : undefined;
  if (binding.requiresWorkspace && location?.kind !== binding.requiresWorkspace) return;
  if (binding.workspaceArgument && !location?.id) return;

  let target: Ref | undefined;
  if (binding.target.kind === 'row') {
    if (!row || row.ref.home !== spec.home || command.target !== row.ref.kind) return;
    target = row.ref;
  } else if (binding.target.kind === 'reference') {
    const id = readField(row?.entity, binding.target.field);
    if (!row || row.ref.home !== spec.home || command.target !== binding.target.entity || typeof id !== 'string' || !id.trim()) return;
    target = { home: row.ref.home, kind: binding.target.entity, id };
  } else if (binding.target.kind === 'workspace') {
    const id = context?.workspace?.id ?? context?.startWorkspace;
    if (binding.slot !== 'header' || command.target !== 'workspace' || !id
        || (!id.startsWith(spec.home + '~') && !context?.workspaceLocations?.some(item => item.id === id))) return;
    target = { home: spec.home, kind: 'workspace', id };
  } else if (binding.target.kind === 'chat') {
    const id = context?.chatId;
    if (binding.slot !== 'header' || command.target !== 'chat' || !id?.startsWith(spec.home + '~')) return;
    target = { home: spec.home, kind: 'chat', id };
  } else if (command.target !== 'none') return;

  const args: Record<string, Value | null> = {};
  for (const [key, source] of Object.entries(binding.arguments ?? {})) {
    const value = 'literal' in source ? source.literal : readField(row?.entity, source.field);
    if (value !== null && typeof value !== 'boolean' && typeof value !== 'number' && typeof value !== 'string') return;
    if ('field' in source && (value === null || value === '')) return;
    args[key] = value;
  }
  if (binding.workspaceArgument && location?.id) args[binding.workspaceArgument] = location.id;
  const source = binding.form?.rowFields;
  const formFields = source && recordFormFields(readField(row?.entity, source.field));
  if (source && !formFields) return;
  const formDefaults = binding.form && Object.fromEntries(binding.form.fields.flatMap(field => {
    const value = readField(row?.entity, field.defaultField);
    return typeof value === 'string' ? [[field.id, value]] : field.kind === 'checkbox' && typeof value === 'boolean' ? [[field.id, String(value)]] : [];
  }));
  const caption = binding.confirmContext && humanText(readField(row?.entity, binding.confirmContext.field));
  const confirmContext = caption && binding.confirmContext ? binding.confirmContext.label + ' · ' + caption : undefined;
  const waiting = !!binding.needs && !matchesCondition(row?.entity, binding.needs);
  return { binding, target, arguments: args, ...(waiting && { waiting }), formFields, formDefaults, confirmContext, confirm: command.confirm === 'human' || command.effect === 'destructive' };
}
