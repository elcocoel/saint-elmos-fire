import type { JsonValue } from './settings-form';

/** What a map or a list of objects (MCP servers, env, model aliases, hooks) holds, by name. Values a key names as secret
 *  are masked. */

type Node = JsonValue | undefined;
const SECRET = /(api[-_]?key|token|secret|password|passphrase|authorization|bearer|credential|cookie)/i;
/** A setting's name that ends in what it holds (Hermes's `password_hash`, an `api_key`), not one that only speaks of it
 *  (`threshold_tokens`, `token_env`, `apiKeyHelper`). */
const SECRET_NAME = /(api[-_]?key|token|secret|password|passphrase|authorization|bearer|credentials?|cookies?)([-_]?hash)?$/i;
/** Whether a setting's text is hidden as it is typed and shown: only text can be a secret, never a number or one of the
 *  app's own choices. */
export const isSecretField = (field: { id: string; kind: string }) =>
  ['text', 'multiline', 'path'].includes(field.kind) && SECRET_NAME.test(field.id);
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
