import { readField } from './list-with-details';
import { relativePath, type HistoryDescription, type RevisionDisplay } from './changes-and-diff';

export function historyRevisionMark(value: string, { format, length }: RevisionDisplay) {
  if (format !== 'short-hash' || !/^[a-f\d]+$/i.test(value)) return;
  return { text: value.slice(0, length), value };
}

const stringValue = (value: unknown) => typeof value === 'string' ? value : undefined;
const rowsAt = (value: unknown, field: string): unknown[] => {
  const rows = readField(value, field);
  return Array.isArray(rows) ? rows : [];
};
const lineCount = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined;

export function historyRows(spec: HistoryDescription, history: unknown) {
  const { row } = spec;
  return rowsAt(history, spec.items).flatMap(data => {
    const id = stringValue(readField(data, row.id));
    const subject = stringValue(readField(data, row.subject));
    if (!id || subject === undefined) return [];
    const references = rowsAt(data, row.references).flatMap(ref => {
      const id = stringValue(readField(ref, row.refId));
      const name = stringValue(readField(ref, row.refName));
      return id && name ? [{ id, name }] : [];
    });
    const time = readField(data, row.time);
    return [{ data, id, subject, references, parents: rowsAt(data, row.parents).filter((id): id is string => typeof id === 'string'),
      message: stringValue(readField(data, row.message)),
      author: stringValue(readField(data, row.author)),
      time: typeof time === 'number' && Number.isFinite(new Date(time).getTime()) ? time : undefined }];
  });
}

export function commitFiles(spec: HistoryDescription, comparison: unknown) {
  return rowsAt(comparison, spec.files.items).flatMap(data => {
    const path = relativePath(readField(data, spec.files.path));
    if (!path) return [];
    return [{ data, path, oldPath: relativePath(readField(data, spec.files.oldPath)),
      status: stringValue(readField(data, spec.files.status)),
      added: lineCount(readField(data, spec.files.added)), removed: lineCount(readField(data, spec.files.removed)) }];
  });
}

type Lane = { id: string; color: string };
type Edge = { from: number; to: number; color: string };
type RefRoles = Partial<Record<'current' | 'remote' | 'base', unknown>>;
type GraphRow = { id: string; parents: readonly string[]; references?: readonly { id: string }[] };

export function historyRefRoles(spec: HistoryDescription, result: unknown): RefRoles {
  return {
    current: readField(result, spec.graph.colors?.currentRef),
    remote: readField(result, spec.graph.colors?.remoteRef),
    base: readField(result, spec.graph.colors?.baseRef),
  };
}

// Orca 1.4.255's Git history graph assigns named ref colors before rotating five
// side lanes. A merge parent may be present twice until its own row unifies it.
// Source: src/shared/git/history/git-history-graph.ts (MIT, Lovecast Inc.).
export function layoutHistory(rows: readonly GraphRow[], roles: RefRoles = {}) {
  const refs = new Map(Object.entries(roles).filter(([, id]) => typeof id === 'string').map(([color, id]) => [id, color]));
  const byId = new Map(rows.map(row => [row.id, row]));
  const refColor = (row?: GraphRow) => row?.references?.map(ref => refs.get(ref.id)).find(color => color !== undefined);
  let lanes: Lane[] = [];
  let color = 0;
  return rows.map(row => {
    const incoming = lanes;
    const active = incoming.findIndex(item => item.id === row.id);
    const lane = active < 0 ? incoming.length : active;
    const primary = row.parents[0];
    const down: Edge[] = [];
    lanes = [];
    for (const [from, item] of incoming.entries()) {
      if (item.id !== row.id) {
        down.push({ from, to: lanes.length, color: item.color });
        lanes.push(item);
      } else if (from === active && primary) {
        lanes.push({ id: primary, color: refColor(row) ?? item.color });
      }
    }
    const added: Edge[] = [];
    for (const [index, parent] of row.parents.entries()) {
      if (index === 0 && active >= 0) {
        added.push({ from: lane, to: lane, color: lanes[lane].color });
        continue;
      }
      const parentColor = refColor(index === 0 ? row : byId.get(parent)) ?? String((color++ % 5) + 1);
      added.push({ from: lane, to: lanes.length, color: parentColor });
      lanes.push({ id: parent, color: parentColor });
    }
    const nodeColor = (!primary && incoming[lane]?.color) || lanes[lane]?.color || incoming[lane]?.color || 'current';
    const up = incoming.map(({ id, color }, index) => ({ from: index, to: id === row.id ? lane : index, color }));
    return { lane, color: nodeColor, up, down: [...down, ...added], width: Math.max(lane + 1, incoming.length, lanes.length),
      continuing: lanes.map(item => item.color) };
  });
}
