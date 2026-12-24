import { SettingsCard, SettingsNote, SettingsOpen, SettingsRow, SettingsTable, SettingsValue } from '@elmo/ui/settings/parts';
import type { JsonValue } from './settings-form';
import { columns, entries, isNested, summary } from './settings-values';

/** The page of one map or list: a row per entry, never a JSON wall; an entry that holds more opens its own page. */
export function SettingsObjectDetail({ value, parent, open }: {
  value: JsonValue | undefined; parent: string; open: (name: string) => void;
}) {
  const rows = entries(value);
  if (!rows.length) return <SettingsNote live>Nothing set.</SettingsNote>;
  const heads = columns(value);
  // Every entry is a record: its keys are the column headings, a row per entry, a map's names first.
  const named = !Array.isArray(value);
  if (heads) return <SettingsCard><SettingsTable columns={[...(named ? [''] : []), ...heads]} rows={rows.map(([name, item], index) => ({
    key: name + index, name: named,
    cells: [...(named ? [name] : []), ...heads.map(head => summary((item as { [key: string]: JsonValue })[head], head, parent))],
  }))} /></SettingsCard>;
  return <SettingsCard>{rows.map(([name, item], index) => {
    const text = summary(item, name, parent);
    return <SettingsRow key={name + index} label={name}>{({ labelId }) => isNested(item) && text !== '—'
      ? <SettingsOpen label={name} value={text} onOpen={() => open(name)} />
      : <SettingsValue labelledBy={labelId}>{Array.isArray(item) && item.length && !isNested(item) ? item.map(entry => summary(entry, name, parent)) : text}</SettingsValue>}
    </SettingsRow>;
  })}</SettingsCard>;
}
