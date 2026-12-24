import { humanText, readField, type ListActionForm, type ListCommand, type ListEntity } from './list-with-details';

export type Lane = { id: string; label: string; color?: string };
export type BoardField = { field: string; label?: string; prefix?: string; trimPrefix?: string; icon?: 'branch' | 'folder' };
export type BoardMark = {
  field: string;
  label: string;
} & (
  | { format: 'badge'; entity: string; title: string; color: string }
  | { format: 'avatar'; markerOnly?: string; inferred?: string }
  | { format: 'warning' | 'age' }
  | { format: 'review'; state: string }
  | { format: 'count'; icon: 'comment' | 'subtasks' | 'links' | 'warning'; total?: string }
);
type Disclosure = { field: string; id: string; title: string; state: string; singular: string; plural: string };
type Predicate = { field: string; equals?: string | boolean; exclude?: boolean };
type Scalar = string | boolean;
type Binding = { command: string; arguments?: Record<string, { field: string } | { literal: Scalar }> };
export type BoardCreate = { label: string; command: string; keyArgument?: string; form: ListActionForm; resultId?: string };
export type BoardDescription = {
  version: 1; home: string; section: string; kind: 'board'; families: string[]; source: string;
  layout?: 'roster';
  /** Opens as a page over the chats (SectionPage.tsx). */
  placement?: 'page';
  header: {
    title: string; count?: boolean; filterLabel?: string; filterText?: string;
    search: { label: string; fields: string[]; first?: boolean; ownerShortcut?: true };
    scope?: { entity: string; label: string; title: string; field: string; all?: string; initial?: string; remote?: boolean };
    filters?: { label: string; all: string; field: string }[];
    create?: BoardCreate;
  };
  collection: {
    entity: string; source?: 'window'; where?: Predicate[]; title: string; status: string; owner?: BoardField;
    meta?: BoardField[]; marks?: BoardMark[]; excerpt?: string; attention?: string; glyph?: string; callout?: string; stateMark?: string;
    excerpts?: { field: string; label?: string; labelField?: string; fallback?: string; lines: 1 | 2 }[];
    disclosure?: Disclosure;
    order?: { field: string; descending?: boolean }[];
    manualOrder?: { entity: string; id: string; field: string; value: string; fields: string[] };
  };
  lanes?: {
    order: Lane[]; default?: string; collapseEmpty?: boolean;
    from?: { entity: string; id?: string; field: string };
    palette?: Record<string, string>;
    create?: BoardCreate & { entity: string; title: string; targetLabel: string; scopeField?: string; where?: Predicate[];
      laneArgument: string; arguments?: Record<string, Scalar> };
    archived?: { id: string; label: string };
    optional?: { id: string; label: string };
  };
  open: ({ destination: 'workspace'; resultChat: string } & Binding)
    | ({ destination: 'surface' } & Binding)
    | ({ destination: 'detail'; fields: BoardField[]; sections: {
      label: string; path: string; fields?: BoardField[];
    }[] } & Binding);
  pin?: { command: string; title: string; hint: string; field: string; add: string; remove: string;
    argument: string; arguments: Record<string, Scalar>; where?: Predicate[] };
  move?: Binding & { argument: string; eligible?: string; label: string; where?: Predicate[] };
  states: { empty: string; emptyLane: string; noMatches: string; unavailable: string; failed: string };
};

export type BoardColumn = Lane & { cards: ListEntity[]; dot?: string };
const read = (row: ListEntity | undefined, field: string) => readField(row?.entity, field);
const name = (value: unknown) => typeof value === 'string' ? value : '';

function matches(row: ListEntity, predicates?: Predicate[]) {
  return predicates?.every(({ field, equals, exclude }) => {
    const value = read(row, field);
    const yes = equals === undefined ? value != null && value !== '' : value === equals;
    return exclude ? !yes : yes;
  }) ?? true;
}

export const boardCards = (spec: BoardDescription, rows: readonly ListEntity[]) =>
  rows.filter(row => row.ref.kind === spec.collection.entity && matches(row, spec.collection.where));

export function boardDisclosure(card: ListEntity, spec: Disclosure | undefined) {
  const items = spec && read(card, spec.field);
  if (!spec || !Array.isArray(items)) return [];
  return items.flatMap(item => {
    const id = name(readField(item, spec.id));
    const title = humanText(readField(item, spec.title));
    return id && title ? [{ id, title, state: name(readField(item, spec.state)) }] : [];
  });
}

function matchesQuery(spec: BoardDescription, card: ListEntity, query: string) {
  const { collection, header } = spec;
  return header.search.fields.some(field => humanText(read(card, field))?.toLowerCase().includes(query))
    || boardDisclosure(card, collection.disclosure).some(child => child.title.toLowerCase().includes(query))
    || collection.marks?.some(mark => {
      if (mark.format !== 'review') return false;
      const number = read(card, mark.field);
      return typeof number === 'number' && ('#' + number).includes(query);
    });
}

function statusOf(spec: BoardDescription, columns: Lane[], card: ListEntity) {
  const status = name(read(card, spec.collection.status));
  const fallback = spec.lanes?.default;
  if (columns.some(lane => lane.id === status)) return status;
  return columns.some(lane => lane.id === fallback) ? fallback : columns[0]?.id;
}

export function boardColumns(spec: BoardDescription, rows: readonly ListEntity[], scope: ListEntity | undefined,
  query: string, filters: Record<string, string>, showExtraLane = false): BoardColumn[] {
  const { collection, header, lanes } = spec;
  const configured = lanes?.from;
  const settings = configured?.id
    ? rows.find(row => row.ref.kind === configured.entity && row.ref.id === configured.id)
    : scope;
  const offered = configured && read(settings, configured.field);
  const custom = Array.isArray(offered) ? offered.flatMap(item => {
    const id = name(readField(item, 'id')), label = humanText(readField(item, 'label'));
    const color = name(readField(item, 'color'));
    return id && label ? [{ id, label, color }] : [];
  }) : [];
  const definitions = custom.length ? custom : lanes?.order ?? [{ id: '', label: header.title }];
  const defaults = new Map(lanes?.order.map(lane => [lane.id, lane.color]));
  const columns = [...new Map(definitions.map(lane => [lane.id, lane])).values()]
    .map(lane => ({ ...lane, dot: boardColor(lanes?.palette?.[lane.color || defaults.get(lane.id) || lane.id]),
      cards: [] as ListEntity[] }));
  const needle = query.trim().toLowerCase();
  const optionalLane = lanes?.optional ?? lanes?.archived;
  const scopeKey = header.scope?.field;
  const manual = collection.manualOrder;
  const manualSettings = manual && rows.find(row => row.ref.kind === manual.entity && row.ref.id === manual.id);
  const ordering = manual && read(manualSettings, manual.field) === manual.value
    ? manual.fields.map(field => ({ field, descending: true })).concat({ field: collection.title, descending: false })
    : collection.order;

  for (const card of boardCards(spec, rows)) {
    if (scope && scopeKey && read(card, scopeKey) !== scope.ref.id) continue;
    if (optionalLane && optionalLane.id === read(card, collection.status) && !showExtraLane) continue;
    if (needle && !matchesQuery(spec, card, needle)) continue;
    if (Object.entries(filters).some(([field, value]) => value && read(card, field) !== value)) continue;
    columns.find(lane => lane.id === statusOf(spec, columns, card))?.cards.push(card);
  }

  if (ordering) for (const column of columns) column.cards.sort((left, right) => {
    for (const { field, descending } of ordering) {
      const a = read(left, field), b = read(right, field);
      const order = typeof a === 'string' || typeof b === 'string'
        ? name(a).localeCompare(name(b)) : (Number(a) || 0) - (Number(b) || 0);
      if (order) return descending ? -order : order;
    }
    return 0;
  });
  return optionalLane && !showExtraLane ? columns.filter(lane => lane.id !== optionalLane.id) : columns;
}

export function boardCommand(spec: BoardDescription, catalogue: readonly ListCommand[], name: string,
  target: string, effect?: ListCommand['effect']) {
  return catalogue.find(command => command.name === name && spec.families.includes(command.family)
    && command.target === target && (!effect || command.effect === effect) && !command.subscribe
    && command.effect !== 'destructive' && command.confirm === 'none' && command.support.state === 'supported');
}

export function boardArguments(binding: Binding, row: ListEntity) {
  const args: Record<string, Scalar> = {};
  for (const [key, value] of Object.entries(binding.arguments ?? {})) {
    const text = 'field' in value ? read(row, value.field) : value.literal;
    if (typeof text !== 'string' && typeof text !== 'boolean') return;
    args[key] = text;
  }
  return args;
}

export function boardMoves(spec: BoardDescription, columns: BoardColumn[], card: ListEntity, catalogue: readonly ListCommand[]) {
  const move = spec.move;
  if (!move || !matches(card, move.where) || !boardCommand(spec, catalogue, move.command, card.ref.kind, 'write')) return [];
  const args = boardArguments(move, card);
  if (!args) return [];
  const status = statusOf(spec, columns, card);
  const eligible = move.eligible ? read(card, move.eligible) : null;
  return columns.filter(lane => lane.id !== status && (!move.eligible || (Array.isArray(eligible) && eligible.includes(lane.id))))
    .map(lane => ({ ...lane, arguments: { ...args, [move.argument]: lane.id } }));
}

export const boardColor = (value: unknown) => typeof value === 'string' && /^#[a-f\d]{6}$/i.test(value) ? value : undefined;

export function boardPin(spec: BoardDescription, card: ListEntity, catalogue: readonly ListCommand[]) {
  const pin = spec.pin;
  if (!pin || !matches(card, pin.where) || !boardCommand(spec, catalogue, pin.command, card.ref.kind, 'write')) return;
  const set = read(card, pin.field) !== true;
  return { command: pin.command, label: set ? pin.add : pin.remove, set, arguments: { ...pin.arguments, [pin.argument]: set } };
}

export function boardCreateTargets(spec: BoardDescription, rows: readonly ListEntity[], scope: ListEntity | undefined,
  catalogue: readonly ListCommand[]) {
  const create = spec.lanes?.create;
  if (!create || !boardCommand(spec, catalogue, create.command, create.entity, 'write')) return [];
  const ids = create.scopeField && scope ? read(scope, create.scopeField) : undefined;
  return rows.filter(row => row.ref.kind === create.entity && matches(row, create.where)
    && (!scope || !create.scopeField || (Array.isArray(ids) && ids.includes(row.ref.id))));
}

const relativeAge = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto', style: 'short' });
const ageUnits = [['day', 86400000], ['hour', 3600000], ['minute', 60000], ['second', 1000]] as const;

export function boardAge(at: unknown, now = Date.now()) {
  if (typeof at !== 'number' || !Number.isFinite(at) || at <= 0 || at > 8640000000000000) return;
  const diff = at - now;
  const [unit, size] = ageUnits.find(([, size]) => Math.abs(diff) >= size) ?? ageUnits[3];
  return relativeAge.format(Math.sign(diff) * Math.round(Math.abs(diff) / size), unit);
}
