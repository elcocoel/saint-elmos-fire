import assert from 'node:assert/strict';
import test from 'node:test';
import { batchCommandFor, commandFor, inputValue, matchingSettings, modelRows, settingsFieldLinks, visibleSettings, type SettingReading, type SettingsDescription, type SettingsGroup } from '../src/settings-form';

test('rejects out-of-range numbers and parses lists as string values', () => {
  const field = { id: 'limit', label: 'Retry limit', help: 'Use 1 to 10', kind: 'number',
    integer: true, minimum: 1, maximum: 10 } as const;
  assert.deepEqual(inputValue(field, '5'), { value: 5 });
  assert.deepEqual(inputValue(field, '5.5'), { error: 'Enter a whole number.' });
  assert.deepEqual(inputValue(field, '11'), { error: 'Enter 10 or less.' });
  assert.deepEqual(inputValue({ ...field, kind: 'list' }, 'a\n\n b\r\nc'), { value: ['a', 'b', 'c'] });
});

test('custom shell arguments keep the user’s whitespace and an empty list', () => {
  const field = { id: 'terminalDefaultShellArgs', label: 'Shell arguments', help: '',
    kind: 'list', presentation: 'shell-arguments' } as const;
  assert.deepEqual(inputValue(field, '--rcfile\n /tmp/shell init \n\n \n'), { value: ['--rcfile', ' /tmp/shell init ', ' '] });
  assert.deepEqual(inputValue(field, ''), { value: [] });
});

test('searches all settings in declaration order while category navigation is scoped', () => {
  const rows = [{ id: 'general', fields: [{ id: 'count', label: 'Repeat', help: 'Count', kind: 'number' as const }] },
    { id: 'ui', fields: [{ id: 'density', label: 'Compact', help: 'Repeat', kind: 'toggle' as const }] }];
  assert.deepEqual(matchingSettings(rows, 'general', ''), [rows[0]]);
  assert.deepEqual(matchingSettings(rows, 'general', 'repeat'), rows);
});

test('field navigation follows visible rows and omits empty record collections', () => {
  const fields: SettingsGroup[] = [{ id: 'events', fields: [
    { id: 'before', label: 'BeforeTool', help: '', kind: 'records' },
    { id: 'after', label: 'AfterTool', help: '', kind: 'records' },
    { id: 'other', label: 'Other', help: '', kind: 'list' },
  ] }];
  const values: Record<string, SettingReading> = {
    before: { state: 'read-only', records: [{ source: 'User', matcher: 'Read', type: 'command' }] },
    after: { state: 'read-only', records: [] },
    other: { state: 'read-only', value: ['Defined'] },
  };
  assert.deepEqual(settingsFieldLinks(fields, values).map(field => field.id), ['before']);
  assert.deepEqual(settingsFieldLinks(fields, values, true).map(field => field.id), ['before', 'other']);
  assert.deepEqual(settingsFieldLinks(fields, {}).map(field => field.id), []);
});

test('settings pages hide platform-specific and empty dependent rows while retaining their data', () => {
  const groups: SettingsGroup[] = [{ id: 'hosts', fields: [
    { id: 'hosts', label: 'Hosts', help: '', kind: 'list' },
    { id: 'port', label: 'Port', help: '', kind: 'number', visibleWhen: { field: 'hosts', present: true } },
    { id: 'windows', label: 'Windows', help: '', kind: 'toggle' },
  ] }];
  const values: Record<string, SettingReading> = {
    hosts: { state: 'read-only', value: [] },
    port: { state: 'read-only', value: 22 },
    windows: { state: 'read-only', value: false, hidden: true },
  };
  assert.deepEqual(visibleSettings(groups, values, {})[0].fields.map(field => field.id), ['hosts']);
  assert.deepEqual(visibleSettings(groups, values, { hosts: ['Scratch'] })[0].fields.map(field => field.id), ['hosts', 'port']);
  assert.equal(values.port.value, 22);
});

test('binds only a supported catalogue write in the declared family and target', () => {
  const spec = { commit: { command: 'settings.update' }, families: ['settings'] } as SettingsDescription;
  const entry = { name: 'settings.update', family: 'settings', target: 'settingsScope', effect: 'write' as const,
    confirm: 'none' as const, support: { state: 'supported' } };
  assert.equal(commandFor(spec, [entry]), entry);
  assert.equal(commandFor(spec, [{ ...entry, target: 'none' }]), undefined);
  assert.equal(commandFor(spec, [{ ...entry, support: { state: 'denied' } }]), undefined);
});

test('a batch setting binds only a supported destructive command with human confirmation', () => {
  const spec = { batch: { command: 'settings.apply', label: 'Apply settings', confirm: 'Restart?' },
    families: ['settings'] } as SettingsDescription;
  const entry = { name: 'settings.apply', family: 'settings', target: 'settingsScope', effect: 'destructive' as const,
    confirm: 'human' as const, support: { state: 'supported' } };
  assert.equal(batchCommandFor(spec, [entry]), entry);
  assert.equal(batchCommandFor(spec, [{ ...entry, effect: 'write' }]), undefined);
  assert.equal(batchCommandFor(spec, [{ ...entry, confirm: 'none' }]), undefined);
  assert.equal(batchCommandFor(spec, [{ ...entry, support: { state: 'denied' } }]), undefined);
});

test('uses snapshot choices only when the field opts into dynamic options', async () => {
  const { settingOptions } = await import('../src/settings-form');
  const model = { id: 'defaultModel', label: 'Default model', help: '', kind: 'choice' as const };
  const reading: SettingReading = { state: 'set', value: 'scratch/local', options: [
    { label: 'Local', value: 'scratch/local' },
  ] };
  assert.deepEqual(settingOptions({ ...model, optionsFromReading: true }, reading), reading.options);
  assert.deepEqual(settingOptions({ ...model, options: [{ label: 'Off', value: false }] }, reading),
    [{ label: 'Off', value: false }]);
});

test('a model’s effort is on its model’s row, also when a search finds only the effort', () => {
  const model = { id: 'model', label: 'Model', help: '', kind: 'choice', presentation: 'model', effortField: 'effortLevel', optionsFromReading: true } as const;
  const effort = { id: 'effortLevel', label: 'Effort', help: '', kind: 'choice', options: [{ label: 'High', value: 'high' }] } satisfies SettingsGroup['fields'][number];
  const other = { id: 'language', label: 'Language', help: '', kind: 'text' } as const;
  const ids = (groups: SettingsGroup[]) => groups.map(group => [group.id, ...group.fields.map(field => field.id)]);
  const all: SettingsGroup[] = [{ id: 'one', fields: [model, other] }, { id: 'two', fields: [effort] }];
  assert.deepEqual(ids(modelRows(all, all)), [['one', 'model', 'language']]);
  assert.deepEqual(ids(modelRows(matchingSettings(all, '', 'effort'), all)), [['two', 'model']]);
});
