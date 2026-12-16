import type { DiffLine } from '../lift/src/shared/transcript-widgets/diff';

export type DiffEntry = { line: DiffLine; index: number };
export type DiffDisplayRow = { entry: DiffEntry } | { before?: DiffEntry; after?: DiffEntry };

export function displayRows(entries: readonly DiffEntry[], split: boolean, whitespace: boolean): DiffDisplayRow[] {
  const rows: DiffDisplayRow[] = [];
  for (let i = 0; i < entries.length;) {
    const entry = entries[i++];
    if (entry.line.kind !== 'del' && entry.line.kind !== 'add') {
      rows.push({ entry });
      continue;
    }
    const removed: DiffEntry[] = [];
    const added: DiffEntry[] = [];
    const start = i - 1;
    i = start;
    for (; i < entries.length; i++) {
      const item = entries[i];
      if (item.line.kind === 'del') removed.push(item);
      else if (item.line.kind === 'add') added.push(item);
      else break;
    }
    const beforeOrAfter = entries.slice(start, i);
    const ignored = new Map<number, DiffEntry>();
    for (let n = 0; !whitespace && n < Math.min(removed.length, added.length); n++) {
      const before = removed[n];
      const after = added[n];
      if (before.line.text.trim() !== after.line.text.trim()) continue;
      ignored.set(before.index, { index: before.index,
        line: { kind: 'context', text: after.line.text, oldNo: before.line.oldNo, newNo: after.line.newNo } });
      ignored.set(after.index, before);
    }
    if (split) {
      for (let n = 0; n < Math.max(removed.length, added.length); n++) {
        const before = removed[n];
        const after = added[n];
        const common = before && ignored.get(before.index);
        rows.push(common ? { entry: common } : { before, after });
      }
    } else {
      for (const item of beforeOrAfter) {
        const common = ignored.get(item.index);
        if (!common) rows.push({ entry: item });
        else if (item.line.kind === 'del') rows.push({ entry: common });
      }
    }
  }
  return rows;
}

export type CollapsedDiffRow = DiffDisplayRow | { hidden: DiffDisplayRow[] };

export function collapseContext(rows: readonly DiffDisplayRow[]): CollapsedDiffRow[] {
  const result: CollapsedDiffRow[] = [];
  let run: DiffDisplayRow[] = [];
  function flush() {
    if (run.length <= 4) result.push(...run);
    else result.push(...run.slice(0, 2), { hidden: run.slice(2, -2) }, ...run.slice(-2));
    run = [];
  }
  for (const row of rows) {
    if ('entry' in row && row.entry.line.kind === 'context') run.push(row);
    else { flush(); result.push(row); }
  }
  flush();
  return result;
}
