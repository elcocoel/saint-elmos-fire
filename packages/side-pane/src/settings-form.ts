import type { ListCommand } from './list-with-details';

export type SettingValue = string | number | boolean | string[];
export type JsonValue = SettingValue | null | JsonValue[] | { [key: string]: JsonValue };
export type SettingOption = { label: string; value: string | number | boolean };
export type SettingField = {
  id: string; label: string; help: string; default?: SettingValue; restart?: boolean; mark?: boolean; allowEmpty?: boolean; confirm?: string; access?: 'read-only' | 'batch';
  stacked?: true; detailFor?: string; lockReason?: string; dependsOn?: string; batchMultiplier?: number; batchReset?: string;
  variables?: string[];
  wide?: true;
  platform?: 'windows'; unsetLabel?: string; unit?: string;
  visibleWhen?: { field: string } & ({ equals: string | boolean | number } | { present: true });
  unified?: 'mcp' | 'notifications' | 'terminal';
  /** Read by the app's connection: a list each file adds to, and the name the app itself sets this one by. */
  merged?: true; appKey?: string;
} & (
  | { kind: 'toggle' | 'multiline' | 'records' | 'file' | 'namedList' | 'color' | 'agentPicker' }
  // A value the form has no control for (a map, a list of objects, a union of types), shown as written and read-only.
  | { kind: 'json' }
  // A list's items are the user's own words, or picked from the app's options where it offers them (`optionsFromReading`).
  | { kind: 'list'; presentation?: 'shell-arguments' | 'development-folders' | 'host-locations'; optionsFromReading?: true; optionSearch?: string }
  | { kind: 'text' | 'path'; pattern?: string }
  | { kind: 'number'; minimum?: number; maximum?: number; integer?: boolean; /** A fraction shown as a percent. */ percent?: true }
  | ({ kind: 'choice'; allowCustom?: true; optionSearch?: string; presentation?: 'segments' | 'picker' | 'model';
    /** A model's effort: the field chosen in its picker (`modelRows`), not on a row of its own. */
    effortField?: string } & (
    { options: SettingOption[]; optionsFromReading?: never } |
    { options?: never; optionsFromReading: true }
  ))
  | { kind: 'handoff'; instruction: string; launch?: { command: string; label: string } }
);
export type SettingsGroup = { id: string; agent?: string; label?: string; description?: string; collapsed?: true; inline?: true;
  presentation?: 'ssh-hosts' | 'project-hosts'; fields: SettingField[] };
export type SettingsPage = {
  id: string; label: string; description: string; category: string; groups: string[];
  icon: 'agents' | 'accounts' | 'general' | 'git' | 'terminal' | 'chat' | 'ssh' | 'privacy' | 'advanced' | 'experimental' | 'plugins';
};
export type SettingsDescription = {
  version: 1; home: string; section: string; kind: 'settings-form'; families: string[]; title: string; source: string;
  scopeLabel?: string; scope?: 'workspace'; categoryLabel?: string; searchLabel?: string; resetLabel?: string;
  fieldNavigation?: { label: string; mark?: boolean };
  pages?: SettingsPage[]; navigationLabel?: string; defaultPage?: string;
  commit?: { command: string; mode: 'immediate' | 'scope'; label: string };
  batch?: { command: string; label: string; confirm: string };
  inventory?: string;
  /** The fields, groups and pages come from the installed app at launch (`useAppSettingsDescription`). */
  fieldsFrom?: 'app';
  workspaceScoped?: boolean;
  configuredOnly?: boolean; emptyLabel?: string; note?: string;
  groups: SettingsGroup[];
};
export type SettingRecord = { source: string; mark?: string; matcher: string; type: string };
export type RecipeAgent = { id: string; label: string; defaultModel?: string; savedModel?: string; savedEffort?: string;
  models: { value: string; label: string; defaultEffort?: string; efforts: { value: string; label: string }[] }[] };
export type HostLocation = { id: string; host: string; label: string; editable: boolean; status?: string; repo?: string };
export type SettingReading = {
  state: 'set' | 'unset' | 'managed' | 'unavailable' | 'read-only';
  value?: SettingValue; stored?: boolean; source?: string; detail?: string; records?: SettingRecord[];
  hidden?: true;
  options?: SettingOption[]; choicesByValue?: Record<string, SettingOption[]>;
  hostList?: { windows: boolean; targets: { id: string; editable: boolean; configAlias?: string }[] };
  hostLocations?: HostLocation[];
  hostSetup?: { project: string; options: { value: string; label: string }[] };
  agentPicker?: { defaultAgent: string; agents: RecipeAgent[] };
  lists?: { name: string; items: string[] }[];
};
export type SettingsRow = {
  ref: { home: string; kind: string; id: string };
  entity: { label: string; detail?: string; revision: string; batchRevision?: string; access: 'editable' | 'read-only' | 'managed';
    values: Record<string, SettingReading> };
};
export type SettingChanges = Record<string, SettingValue | null>;

export function settingOptions(field: Extract<SettingField, { kind: 'choice' }>, reading: SettingReading) {
  return (field.optionsFromReading ? reading.options : field.options) ?? [];
}

/** Whether this row takes a change here: the page may write, and the app says this one is the user's to set. */
export const canChange = (field: SettingField, reading: SettingReading, writable: boolean) =>
  writable && field.access !== 'read-only' && field.kind !== 'handoff' && field.kind !== 'records' && field.kind !== 'json'
  && (reading.state === 'set' || reading.state === 'unset');

export function commandFor(spec: SettingsDescription, catalogue: readonly ListCommand[]) {
  return catalogue.find(command => command.name === spec.commit?.command && spec.families.includes(command.family)
    && command.target === (spec.inventory ?? 'settingsScope') && command.effect === 'write'
    && command.support.state === 'supported' && !command.subscribe
    && (command.confirm === 'none' || command.confirm === 'human'));
}

export function batchCommandFor(spec: SettingsDescription, catalogue: readonly ListCommand[]) {
  return catalogue.find(command => command.name === spec.batch?.command && spec.families.includes(command.family)
    && command.target === 'settingsScope' && command.effect === 'destructive' && command.confirm === 'human'
    && command.support.state === 'supported' && !command.subscribe);
}

export function inputValue(field: SettingField, raw: string): { value: SettingValue } | { error: string } {
  if (field.kind === 'list') {
    const lines = raw.split(/\r?\n/);
    const items = (field.presentation === 'shell-arguments' ? lines : lines.map(line => line.trim())).filter(Boolean);
    return items.length > 100 || items.some(item => item.length > 4096 || item.includes('\0'))
      ? { error: 'Use up to 100 items.' } : { value: items };
  }
  if (field.kind === 'number') {
    const number = Number(raw);
    if (!raw.trim() || !Number.isFinite(number) || Math.abs(number) > Number.MAX_SAFE_INTEGER) return { error: 'Enter a number.' };
    if (field.integer && !Number.isInteger(number)) return { error: 'Enter a whole number.' };
    if (field.minimum !== undefined && number < field.minimum) return { error: `Enter ${field.minimum} or more.` };
    if (field.maximum !== undefined && number > field.maximum) return { error: `Enter ${field.maximum} or less.` };
    return { value: number };
  }
  if (field.kind === 'color' && !/^#[0-9a-f]{6}$/i.test(raw)) return { error: 'Choose a color.' };
  if ((!raw.trim() && !field.allowEmpty) || raw.length > 4096 || raw.includes('\0')) return { error: 'Enter a value.' };
  if ((field.kind === 'text' || field.kind === 'path') && field.pattern && !new RegExp(field.pattern).test(raw))
    return { error: 'Check the format' };
  return { value: raw };
}

export function matchingSettings(groups: SettingsGroup[], category: string, query: string) {
  const needle = query.trim().toLowerCase();
  if (!needle) return groups.filter(group => !category || category === group.id);
  return groups.flatMap(group => {
    const fields = group.fields.filter(field =>
      [group.label, field.label, field.help, field.id].some(text => text?.toLowerCase().includes(needle)));
    return fields.length ? [{ ...group, fields }] : [];
  });
}

/** A model's effort is on its model's row: the effort's own row gives way to that one, wherever a search or a page shows it. */
export function modelRows(groups: SettingsGroup[], all: SettingsGroup[]) {
  const models = new Map(all.flatMap(group => group.fields.flatMap(field =>
    field.kind === 'choice' && field.effortField ? [[field.effortField, field] as const] : [])));
  const shown = new Set(groups.flatMap(group => group.fields.map(field => field.id)));
  return groups.flatMap(group => {
    const fields = group.fields.flatMap(field => {
      const model = models.get(field.id);
      if (!model) return [field];
      if (shown.has(model.id)) return [];
      shown.add(model.id);
      return [model];
    });
    return fields.length ? [{ ...group, fields }] : [];
  });
}

export function visibleSettings(groups: SettingsGroup[], values: SettingsRow['entity']['values'], draft: SettingChanges) {
  return groups.flatMap(group => {
    const fields = group.fields.filter(field => {
      if (values[field.id]?.hidden) return false;
      const condition = field.visibleWhen;
      if (!condition) return true;
      const value = draft[condition.field] ?? values[condition.field]?.value;
      return 'equals' in condition ? condition.equals === value
        : Array.isArray(value) ? value.length > 0 : value !== undefined && value !== '';
    });
    return fields.length ? [{ ...group, fields }] : [];
  });
}

export function settingsFieldLinks(groups: SettingsGroup[], values: SettingsRow['entity']['values'], all = false) {
  return groups.flatMap(group => group.fields.filter(field => field.kind === 'records'
    ? !!values[field.id]?.records?.length : all && field.id in values));
}

export function handoffCommandFor(spec: SettingsDescription, field: SettingField, catalogue: readonly ListCommand[]) {
  if (field.kind !== 'handoff' || !field.launch || !spec.inventory) return;
  return catalogue.find(command => command.name === field.launch?.command && spec.families.includes(command.family)
    && command.target === spec.inventory && command.effect === 'write' && command.confirm === 'none'
    && command.support.state === 'supported' && !command.subscribe);
}
