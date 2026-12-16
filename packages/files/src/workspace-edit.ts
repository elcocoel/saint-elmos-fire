type SourceChange = {
  range: {
    startLineNumber: number; startColumn: number;
    endLineNumber: number; endColumn: number;
  };
  text: string;
};

export function sourceEditorText(content: string) {
  return content.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
}

/** Monaco reports edits in model coordinates, even though its model normalizes line endings. */
export function applySourceChanges(content: string, changes: readonly SourceChange[]) {
  const bomLength = content.startsWith('\uFEFF') ? 1 : 0;
  const starts = [bomLength];
  const endings: string[] = [];
  for (const match of content.matchAll(/\r\n|\r|\n/g)) {
    starts.push(match.index + match[0].length);
    endings.push(match[0]);
  }
  const edits = changes.map(({ range, text }) => {
    const first = range.startLineNumber - 1;
    const last = range.endLineNumber - 1;
    const start = starts[first] + range.startColumn - 1;
    const end = starts[last] + range.endColumn - 1;
    const nearby = endings[first] ?? endings[first - 1] ?? '\n';
    let row = first;
    const replacement = text.replace(/\r\n|\r|\n/g, () => row < last ? endings[row++] : nearby);
    return { start, end, replacement };
  }).sort((left, right) => right.start - left.start || right.end - left.end);
  return edits.reduce((text, { start, end, replacement }) => text.slice(0, start) + replacement + text.slice(end), content);
}

const lineEnding = { L: '\n', C: '\r\n', R: '\r' } as const;
type Ending = keyof typeof lineEnding;
type SourceFormat = { bom: boolean; endings: string; count: number };

// Store one byte-order flag and the line endings per state. Monaco retains the text itself.
export class SourceHistory {
  private formats = new Map<number, SourceFormat>();
  private retained = 0;
  private latest?: SourceFormat;

  remember(revision: number, content: string) {
    if (this.formats.has(revision)) return;
    const lines = content.match(/\r\n|\r|\n/g) ?? [];
    const kinds = lines.map(ending => ending === '\r\n' ? 'C' : ending === '\r' ? 'R' : 'L');
    const bom = content.startsWith('\uFEFF');
    const endings = kinds.every(kind => kind === kinds[0]) ? kinds[0] ?? '' : kinds.join('');
    const previous = this.latest;
    const format = previous?.endings === endings && previous.bom === bom && previous.count === lines.length
      ? previous : { bom, endings, count: lines.length };
    this.latest = format;
    this.formats.set(revision, format);
    this.retained += format.endings.length;
    while (this.formats.size > 16_384 || this.retained > 32 * 1024 * 1024) {
      const first = this.formats.keys().next().value;
      if (first === undefined) break;
      this.retained -= this.formats.get(first)!.endings.length;
      this.formats.delete(first);
    }
  }

  restore(revision: number, model: string): string | undefined {
    const format = this.formats.get(revision);
    if (!format) return undefined;
    let count = 0;
    const text = model.replace(/\r\n|\r|\n/g, () => {
      const kind = format.endings[format.endings.length === 1 ? 0 : count] as Ending | undefined;
      count++;
      return kind ? lineEnding[kind] : '\n';
    });
    return count === format.count ? (format.bom ? '\uFEFF' : '') + text : undefined;
  }
}

// Orca uses two FNV lanes over UTF-16 plus the length to identify an unchanged file.
// Signature format from stablyai/orca, MIT, Copyright (c) 2026 Lovecast Inc.
export function diskSignature(text: string) {
  let first = 2166136261;
  let second = 84696351;
  for (let index = 0; index < text.length; index++) {
    const unit = text.charCodeAt(index);
    first = Math.imul(first ^ unit, 16777619);
    second = Math.imul(second ^ unit, 1099511627);
  }
  return `${(first >>> 0).toString(16)}-${(second >>> 0).toString(16)}-${text.length.toString(16)}`;
}

export async function workspaceEditCall<T>(workspace: string, command: string, fields: object = {}, signal?: AbortSignal): Promise<T> {
  const reply = await fetch(`/api/orca/files/${command}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, signal,
    body: JSON.stringify({ ...fields, worktree: workspace }),
  });
  const data = await reply.json().catch(() => null);
  if (!reply.ok) throw new Error(data?.message || 'Orca could not complete the file action.');
  return data as T;
}

export async function readEditableFile(workspace: string, relativePath: string, signal?: AbortSignal) {
  const reply = await workspaceEditCall<{ content?: string; truncated?: boolean }>(workspace, 'files.workspaceRead', { relativePath }, signal);
  if (typeof reply?.content !== 'string' || reply.truncated) throw new Error('The complete file is unavailable.');
  if (reply.content.includes('\uFFFD')) throw new Error('The file could not be read as lossless UTF-8.');
  return reply.content;
}

export async function saveEditableFile(workspace: string, relativePath: string, previous: string, content: string) {
  const reply = await workspaceEditCall<{ ok?: boolean }>(workspace, 'files.writeIfUnchanged', {
    relativePath, content, diskPrecondition: { expectedSignature: diskSignature(previous), requireLosslessUtf8: true },
  });
  if (reply?.ok !== true) throw new Error('Orca could not confirm the save.');
}
