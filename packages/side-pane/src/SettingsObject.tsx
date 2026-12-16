import { CaretRight } from '@phosphor-icons/react';
import type { JsonValue } from './settings-form';

/** A map or a list of objects (MCP servers, env, model aliases, hooks) as named rows with a detail page in the same
 *  panel, Orca's "value ›" row, never a JSON wall. Values a key names as secret are masked. */

type Node = JsonValue | undefined;
const SECRET = /(api[-_]?key|token|secret|password|passphrase|authorization|bearer|credential|cookie)/i;
/** Whether a setting's own name says its value is a secret (Hermes's `password_hash`, an `api_key`). */
export const isSecretKey = (id: string) => SECRET.test(id.split('.').at(-1) ?? id);
const MASKED_PARENTS = /^(env|headers|environment)$/i;
const NAME_KEYS = ['name', 'id', 'model', 'alias', 'matcher', 'command', 'url', 'title', 'type'];
export const MASK = '••••••••';

const isObject = (value: Node): value is { [key: string]: JsonValue } =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
export const isNested = (value: Node) => isObject(value) || Array.isArray(value) && value.some(item => typeof item === 'object' && item !== null);

/** An item's own name: its name, id, model, matcher or command, else the first one one level down (a Gemini hook
 *  group is named by the command it runs). */
function nameOf(item: Node, depth = 0): string | undefined {
  if (isObject(item)) {
    const own = NAME_KEYS.map(key => item[key]).find(name => typeof name === 'string' && name.trim());
    if (typeof own === 'string') return own;
    if (depth < 2) for (const child of Object.values(item)) {
      const found = Array.isArray(child) ? child.map(entry => nameOf(entry, depth + 1)).find(Boolean) : nameOf(child, depth + 1);
      if (found) return found;
    }
  }
  return undefined;
}

/** The named entries of a map, or of a list (named by the item's own name, else its position). */
export function entries(value: Node): [string, JsonValue][] {
  if (Array.isArray(value)) return value.map((item, index) => [nameOf(item) ?? String(index + 1), item]);
  return isObject(value) ? Object.entries(value) : [];
}

const plain = (value: Node) => value === null || typeof value !== 'object' || Array.isArray(value) && !isNested(value);
/** An object of plain values (a reference model's provider and model): one record, not a map of named entries. */
export const isRecord = (value: Node): value is { [key: string]: JsonValue } =>
  isObject(value) && Object.values(value).every(plain);

/** One line for a value: a record's values ("openai-codex · gpt-5.5"), the names a map or list holds, a plain value as
 *  the app means it, a secret masked. */
export function summary(value: Node, key = '', parent = ''): string {
  if (value === undefined || value === null || value === '') return '—';
  if (typeof value === 'string' && (SECRET.test(key) || MASKED_PARENTS.test(parent))) return MASK;
  if (typeof value === 'boolean') return value ? 'On' : 'Off';
  if (typeof value === 'string' || typeof value === 'number') return String(value);
  if (Array.isArray(value) && !isNested(value)) return value.length ? value.map(item => summary(item, key, parent)).join(', ') : '—';
  if (isObject(value)) {
    // A record, or an entry holding some plain values beside deeper ones (an alias's "extends"): its values.
    const values = Object.entries(value).filter(([, item]) => plain(item) && item !== null && item !== '')
      .map(([name, item]) => summary(item, name, key));
    if (values.length) return values.join(' · ');
  }
  const named = entries(value);
  return named.length ? named.map(([name]) => name).join(', ') : '—';
}

/** The columns of a list or map whose every entry is a record of plain values, or none (then a row per entry). */
export function columns(value: Node): string[] | undefined {
  const rows = entries(value);
  if (!rows.length || !rows.every(([, item]) => isRecord(item))) return undefined;
  const keys = [...new Set(rows.flatMap(([, item]) => Object.keys(item as object)))];
  return keys.length && keys.length <= 6 ? keys : undefined;
}

/** The node a path names inside a value. */
export function at(value: Node, path: readonly string[]): Node {
  return path.reduce<Node>((node, step) => entries(node).find(([name]) => name === step)?.[1], value);
}

export function SettingsObjectOpen({ label, value, describedBy, open }: {
  label: string; value: Node; describedBy?: string; open: (trigger: HTMLElement) => void;
}) {
  const text = summary(value);
  if (text === '—') return <span className="fm-settings-value" aria-label={label}>—</span>;
  return <button type="button" className="fm-picker-trigger fm-settings-open" aria-label={`${label}: ${text}`}
    aria-describedby={describedBy} onClick={event => open(event.currentTarget)}>
    <span className="fm-picker-trigger-label">{text}</span><CaretRight className="fm-picker-chevron" aria-hidden />
  </button>;
}

/** The detail page of one map or list: a row per entry; an entry that holds more opens its own page. */
export function SettingsObjectDetail({ value, parent, open }: {
  value: Node; parent: string; open: (name: string) => void;
}) {
  const rows = entries(value);
  if (!rows.length) return <p className="fm-world-note" role="status">Nothing set.</p>;
  const heads = columns(value);
  if (heads) {
    // Every entry is a record: its keys are the column headings, a row per entry, a map's names first.
    const named = !Array.isArray(value);
    return <div className="fm-settings-page-card"><table className="fm-settings-table">
      <thead><tr>{named && <th scope="col" aria-label="Name" />}{heads.map(head => <th scope="col" key={head}>{head}</th>)}</tr></thead>
      <tbody>{rows.map(([name, item], index) => <tr key={name + index}>
        {named && <th scope="row">{name}</th>}
        {heads.map(head => <td key={head}>{summary((item as { [key: string]: JsonValue })[head], head, parent)}</td>)}
      </tr>)}</tbody>
    </table></div>;
  }
  return <div className="fm-settings-page-card">
    {rows.map(([name, item], index) => <div className="fm-settings-row fr-row" key={name + index}>
      <span className="fr-row-text">{name}</span>
      <div className="fm-settings-control">
        {isNested(item) ? <SettingsObjectOpen label={name} value={item} open={() => open(name)} />
          : Array.isArray(item) && item.length ? <span className="fm-settings-value">
            {item.map((entry, position) => <span className="fm-settings-list-value" key={position}>{summary(entry, name, parent)}</span>)}</span>
          : <span className="fm-settings-value">{summary(item, name, parent)}</span>}
      </div>
    </div>)}
  </div>;
}
