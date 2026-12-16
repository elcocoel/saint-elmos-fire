import { readField, type ListCommand, type ListEntity } from './list-with-details';

type OnState = { title: string; text?: string };
type TimeFields = { started?: string; finished?: string };
export type StatusRowFields = TimeFields & {
  summaryOnly?: boolean; summary?: string; mark?: string; title: string; status?: string; id: string[]; revision?: string; staleRevision?: string;
  value?: { field: string; unit: string; total?: string; unitField?: string; resets?: string };
  display?: string;
  machineTitle?: string;
  marks?: string[];
  machineValue?: string;
  valueMark?: string;
};
export type StatusDayGrid = {
  field: string; date: string; count: string; label: string; singular: string; plural: string;
  less: string; more: string;
  range?: { start: string; end: string };
};
export type StatusDetailFields = TimeFields & {
  status?: string; conclusion?: string;
  title?: string; summary?: string; text?: string; log?: string; urls?: string[];
  annotations?: { items: string; title: string; message: string; path?: string; line?: string; level?: string; raw?: string };
  jobs?: StatusStepFields & { log?: string; steps?: StatusStepFields };
};
type StatusStepFields = TimeFields & { items: string; title: string; status: string; conclusion?: string };
export type StatusReviewBinding = {
  command: string; target: string; arguments: Record<string, {from: 'entity' | 'input'; field: string} | {literal: boolean | string | number}>;
};
type Argument = { from: 'entity' | 'row'; field: string; optional?: boolean } | { literal: boolean | number | string };
export type StatusDetailBinding = {
  command: string; target: string; requiresAny: string[];
  arguments: Record<string, Argument>; fullArguments?: Record<string, Argument>; result: StatusDetailFields;
};
export type StatusAction = {
  placement: 'review' | 'failure' | 'detail'; target: string; targetField?: string; command: string;
  arguments: Record<string, Argument>; requiresAny?: string[]; statuses?: string[];
  label: string; menu?: string; hint: string; busy: string; done: string; failed: string;
  customize?: { command: string; label: string; menuItem: string; caption: string; agentLabel: string; inputLabel: string;
    submit: string; failed: string };
  icon: 'repair' | 'refresh' | 'sparkle'; appearance?: 'primary'; openChat?: string; refresh?: boolean;
};
export type StatusDescription = {
  version: 1; home: string; section: string; kind: 'checks-and-status'; families: string[];
  header: { title: string; refresh: string; scopeLabel: string; revisionLabel: string; reviewRevisionLabel?: string };
  collections: [{
    family: string; entity: string; scope: string; scopeKind?: 'chat' | 'home'; workspaceKind?: string;
    mode: 'single' | 'groups' | 'metrics'; items: string; expandedGroups?: boolean; metricPlacement?: 'center';
    dayGrid?: StatusDayGrid;
    headline?: { primary: string; supporting: string[] };
    fields: {
      title: string; state: string; target?: string; branch?: string; revision?: string; reviewRevision?: string;
      reviewTitle?: string; reviewNumber?: string; reviewKind?: string; reviewState?: string; updated?: string;
      status?: string; stale?: string; hasUpstream?: string; operation?: string; category?: string; machineTitle?: string; note?: string; expandable?: string;
    };
    row: StatusRowFields;
  }];
  vocabulary: {
    statuses: Record<string, { label: string; tone: StatusTone; rank: number; total?: string }>;
    totals: { id: string; label: string; tone: StatusTone }[];
    groups?: { states: string[]; statusLabels?: Record<string, string> }[];
    scopeTotals?: { one: string; many: string; allPassing: string; passing: string; counted: {label: string; states: string[]}[] };
    operations?: Record<string, string>;
    reviewStates?: Record<string, string>;
  };
  states: Record<string, OnState> & {
    noTarget: OnState; empty: OnState; refreshing: OnState; failed: OnState; stale: OnState; unavailable: OnState;
    detailLoading: OnState; detailEmpty: OnState; detailFailed: OnState;
  };
  details?: StatusDetailBinding[];
  fullDetails?: { open: string; close: string; provider: string; refresh: string; rowUrl: string };
  actions?: StatusAction[];
  openChat?: { command: string; field: string; label: string };
  presentation?: {
    updatedLabel: string;
    failure: { total: string; one: string; many: string; text: string };
    detail: { status: string; started: string; completed: string; jobs: string; failedJobs: string; log: string;
      copy: string; annotations: string; failureStatuses: string[]; marks: { field: string; label: string }[] };
  };
  reviewControls?: {
    autoMerge?: { enabled: string; allowed: string; state: string; enable: string; disable: string; binding: StatusReviewBinding };
    comments?: { title: string; empty: string; loading: string; failed: string; add: string; post: string;
      fields: { id: string; author: string; body: string; date: string; audience?: string };
      read: StatusReviewBinding; write?: StatusReviewBinding };
  };
};

export type StatusTone = 'success' | 'failure' | 'pending' | 'warning' | 'muted' | 'skipped' | 'cancelled';
export type StatusEntity = Record<string, unknown>;
type Ref = ListEntity['ref'];
export type StatusRow = { key: string; data: StatusEntity; title: string; status: string; older: boolean };

export function statusRecords(value: unknown): StatusEntity[] {
  return Array.isArray(value) ? value.filter((row): row is StatusEntity => !!row && typeof row === 'object' && !Array.isArray(row)) : [];
}

export const statusText = (data: unknown, field?: string) => {
  const value = readField(data, field);
  return typeof value === 'string' && value.trim() ? value : undefined;
};

export function statusRows(description: StatusDescription, entity: StatusEntity): StatusRow[] {
  const [collection] = description.collections;
  const fields = collection.row;
  const counts = new Map<string, number>();
  const revision = statusText(entity, collection.fields.reviewRevision)?.toLowerCase();
  const statuses = description.vocabulary.statuses;
  return statusRecords(readField(entity, collection.items)).flatMap(data => {
    const title = statusText(data, fields.title);
    if (!title) return [];
    const identityField = fields.id.find(field => readField(data, field) != null);
    const key = JSON.stringify([revision, identityField, identityField ? readField(data, identityField) : title]);
    const duplicate = counts.get(key) ?? 0;
    counts.set(key, duplicate + 1);
    const observed = statusText(data, fields.revision)?.toLowerCase();
    return [{ key: key + duplicate, data, title, status: statusText(data, fields.status) ?? '',
      older: !!statusText(data, fields.staleRevision) || !!(observed && revision && observed !== revision) }];
  }).sort((a, b) => (statusWord(statuses, a.status)?.rank ?? Infinity) - (statusWord(statuses, b.status)?.rank ?? Infinity));
}

export const statusWord = (statuses: StatusDescription['vocabulary']['statuses'], status: string) =>
  Object.hasOwn(statuses, status) ? statuses[status] : undefined;

export function detailStatus(data: StatusEntity, fields: StatusDetailFields) {
  const status = statusText(data, fields.status);
  const conclusion = statusText(data, fields.conclusion);
  if (!fields.conclusion) return status ?? '';
  if (conclusion && conclusion !== 'pending') return conclusion;
  return status === 'completed' ? conclusion ?? 'neutral' : status ?? conclusion ?? '';
}

export function jobStepGroups(description: StatusDescription, job: StatusEntity, fields: StatusStepFields) {
  const steps = statusRecords(readField(job, fields.items));
  const groups: Record<'failed' | 'succeeded' | 'skipped' | 'pending', StatusEntity[]> =
    { failed: [], succeeded: [], skipped: [], pending: [] };
  for (const step of steps) {
    const outcome = detailStatus(step, fields);
    const tone = statusWord(description.vocabulary.statuses, outcome)?.tone;
    if (description.presentation?.detail.failureStatuses.includes(outcome)) groups.failed.push(step);
    else if (tone === 'success') groups.succeeded.push(step);
    else if (tone === 'skipped' || outcome === 'neutral') groups.skipped.push(step);
    else groups.pending.push(step);
  }
  return { ...groups, total: steps.length };
}

export function boundStatusDetail(description: StatusDescription, catalogue: ListCommand[], home: string,
  entity: StatusEntity, row: StatusEntity, full = false) {
  const target = readField(entity, description.collections[0].fields.target) as Partial<Ref> | undefined;
  if (target?.home !== home || typeof target.id !== 'string' || !target.id) return;
  for (const detail of description.details ?? []) {
    if (detail.target !== target.kind || !detail.requiresAny.some(field => readField(row, field) != null)) continue;
    const command = catalogue.find(item => item.name === detail.command && item.effect === 'read'
      && item.target === detail.target && description.families.includes(item.family) && item.support.state === 'supported');
    if (!command) continue;
    const args = Object.fromEntries(Object.entries({ ...detail.arguments, ...(full ? detail.fullArguments : {}) }).flatMap(([key, binding]) => {
      const value = 'literal' in binding ? binding.literal : readField(binding.from === 'entity' ? entity : row, binding.field);
      return value == null ? [] : [[key, value]];
    }));
    return { detail, command, target, args };
  }
}

export function boundStatusActions(description: StatusDescription, catalogue: ListCommand[], home: string,
  entity: StatusEntity, rows: StatusRow[], placement: StatusAction['placement']) {
  const { fields } = description.collections[0];
  if (statusText(entity, fields.state) !== 'ready' || readField(entity, fields.stale) === true) return [];
  return (description.actions ?? []).flatMap(spec => {
    if (spec.placement !== placement) return [];
    const target = spec.targetField ? { home, kind: spec.target, id: readField(entity, spec.targetField) }
      : readField(entity, fields.target) as Partial<Ref> | undefined;
    if (target?.home !== home || target.kind !== spec.target || typeof target.id !== 'string' || !target.id) return [];
    const command = catalogue.find(item => item.name === spec.command && item.target === spec.target
      && item.effect === 'write' && item.confirm === 'human' && item.support.state === 'supported'
      && description.families.includes(item.family));
    if (!command) return [];
    const row = rows.find(row => !row.older && (!spec.statuses || spec.statuses.includes(row.status))
      && (!spec.requiresAny || spec.requiresAny.some(field => readField(row.data, field) != null)));
    const values = Object.entries(spec.arguments).map(([key, source]) => [key, 'literal' in source ? source.literal
      : readField(source.from === 'entity' ? entity : row?.data, source.field)] as const);
    const incomplete = values.some(([key, value]) => {
      const source = spec.arguments[key];
      return value == null && !('optional' in source && source.optional);
    });
    const call = row && !incomplete ? {
      operation: 'invoke' as const, action: command.name, target,
      arguments: Object.fromEntries(values.filter(([, value]) => value != null)),
    } : undefined;
    const read = spec.customize && catalogue.find(item => item.name === spec.customize?.command
      && item.target === spec.target && item.effect === 'read' && item.support.state === 'supported'
      && description.families.includes(item.family));
    const prepare = call && read ? { ...call, action: read.name } : undefined;
    return call || spec.menu ? [{ spec, call, prepare }] : [];
  });
}

export function statusProviderUrl(...urls: Array<string | undefined>) {
  for (const url of urls) {
    if (!url) continue;
    try {
      const parsed = new URL(url);
      if ((parsed.protocol === 'https:' || parsed.protocol === 'http:') && !parsed.username && !parsed.password) return parsed.href;
    } catch { /* A provider is allowed to omit its link. */ }
  }
}

export function statusValue(row: StatusEntity, fields: StatusRowFields['value']): { text: string; value: number; total?: number } | undefined {
  if (!fields) return;
  const value = readField(row, fields.field), total = readField(row, fields.total);
  if (typeof value !== 'number' || !Number.isFinite(value)) return;
  const max = typeof total === 'number' && Number.isFinite(total) && total > 0 ? total : undefined;
  const unit = statusText(row, fields.unitField) ?? fields.unit;
  const formatted = fields.unitField ? value.toLocaleString(undefined, { maximumFractionDigits: 6 }) : value.toLocaleString();
  return { value, total: max, text: [formatted + (max ? ' / ' + max.toLocaleString() : ''), unit].filter(Boolean).join(' ') };
}

type ActivityDay = { date: Date; key: string; count: number };
const dayMs = 86_400_000;

function activityDate(value: unknown) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return;
  const date = new Date(value + 'T00:00:00Z');
  if (Number.isFinite(+date) && date.toISOString().slice(0, 10) === value) return date;
}

export function statusDayGrid(entity: StatusEntity, spec: StatusDayGrid) {
  const counts = new Map<number, ActivityDay>();
  for (const record of statusRecords(readField(entity, spec.field))) {
    const key = readField(record, spec.date), count = readField(record, spec.count);
    const date = activityDate(key);
    if (date && typeof key === 'string' && typeof count === 'number' && Number.isSafeInteger(count)
        && count >= 0 && !counts.has(+date)) counts.set(+date, { date, key, count });
  }
  const dates = [...counts.values()].sort((first, second) => +first.date - +second.date);
  const first = spec.range ? activityDate(readField(entity, spec.range.start)) : dates[0]?.date;
  const last = spec.range ? activityDate(readField(entity, spec.range.end)) : dates.at(-1)?.date;
  if (!first || !last || +last < +first || +last - +first >= 366 * dayMs) return;
  const start = +first;
  const length = (+last - start) / dayMs + 1;
  const offset = (first.getUTCDay() + (spec.range ? 6 : 0)) % 7;
  const days = spec.range ? Array.from({ length }, (_, index) => {
    const time = start + index * dayMs;
    const date = new Date(time);
    return counts.get(time) ?? { date, key: date.toISOString().slice(0, 10), count: 0 };
  }) : dates;
  const slots: (ActivityDay | undefined)[] = [];
  for (const day of days) slots[offset + (+day.date - start) / dayMs] = day;
  return {
    days: days.length,
    total: days.reduce((total, day) => total + day.count, 0),
    weeks: Array.from({ length: Math.ceil(slots.length / 7) }, (_, index) => slots.slice(index * 7, index * 7 + 7)),
    range: spec.range ? { first, last } : undefined,
  };
}

export function statusTimestamp(value: string | undefined, short = false) {
  const instant = Date.parse(value ?? '');
  if (!Number.isFinite(instant)) return '';
  const date = new Date(instant);
  return short ? date.toLocaleString(undefined, {
    month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
  }) : date.toLocaleString();
}

export function checkRunTime(row: StatusEntity, fields: TimeFields, now: number, running: boolean) {
  const anchor = Date.parse(statusText(row, running ? fields.started : fields.finished) ?? '');
  if (!Number.isFinite(anchor)) return '';
  const age = now - anchor;
  if (running) {
    if (age < 60_000) return '<1m';
    return elapsedTime(row, { started: fields.started }, anchor + Math.floor(age / 60_000) * 60_000, true);
  }
  const [unit, length] = age >= 86_400_000 ? ['day', 86_400_000] as const
    : age >= 3_600_000 ? ['hour', 3_600_000] as const : ['minute', 60_000] as const;
  const relative = age < 60_000 ? 'just now'
    : new Intl.RelativeTimeFormat(undefined, { style: 'narrow' }).format(-Math.floor(age / length), unit);
  const duration = elapsedTime(row, fields, now, running);
  return [duration !== '0s' && duration, relative].filter(Boolean).join(' · ');
}

export function boundStatusReview(description: StatusDescription, binding: StatusReviewBinding | undefined,
  catalogue: ListCommand[], home: string, entity: StatusEntity, effect: 'read' | 'write', input: StatusEntity = {}) {
  if (!binding) return;
  const target = readField(entity, description.collections[0].fields.target) as Partial<Ref> | undefined;
  if (target?.home !== home || target.kind !== binding.target || typeof target.id !== 'string' || !target.id) return;
  const command = catalogue.find(item => item.name === binding.command && item.target === binding.target
    && description.families.includes(item.family) && item.support.state === 'supported' && item.effect === effect
    && (effect === 'read' || item.confirm === 'human'));
  if (!command) return;
  if (Object.values(binding.arguments).some(source =>
    'from' in source && source.from === 'entity' && readField(entity, source.field) == null)) return;
  const args = Object.fromEntries(Object.entries(binding.arguments).flatMap(([key, source]) => {
    const value = 'literal' in source ? source.literal : readField(source.from === 'entity' ? entity : input, source.field);
    return value == null ? [] : [[key, value]];
  }));
  return { operation: 'invoke' as const, action: command.name, target, arguments: args };
}

export function elapsedTime(row: StatusEntity, fields: TimeFields, now: number, running: boolean) {
  const started = Date.parse(statusText(row, fields.started) ?? '');
  const end = Date.parse(statusText(row, fields.finished) ?? '');
  const elapsed = (Number.isFinite(end) ? end : running ? now : NaN) - started;
  if (!Number.isFinite(elapsed) || elapsed < 0) return '';
  const seconds = Math.floor(elapsed / 1000), minutes = Math.floor(seconds / 60), hours = Math.floor(minutes / 60);
  if (hours) return minutes % 60 ? `${hours}h ${minutes % 60}m` : `${hours}h`;
  if (minutes) return seconds % 60 ? `${minutes}m ${seconds % 60}s` : `${minutes}m`;
  return `${seconds}s`;
}
