import { basename, dirname, fileCommand, isRelative, join, pathsExist, readDirectory, within, type Entry } from './explorer-data';

const ROOT = '.fire-explorer-trash';
const MARKER = ROOT + '/.gitignore';
const MARKER_CONTENT = '# Fire Explorer Trash\n*\n';
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export type TrashEntry = { id: string; name: string; path: string; isDirectory: boolean; trashedAt: number };
export const isTrashPath = (path: string) => within(path, ROOT);

async function readText(workspace: string, relativePath: string, signal?: AbortSignal) {
  const file = await fileCommand<{ content: string; isBinary?: boolean; truncated?: boolean }>(
    workspace, 'files.workspaceRead', { relativePath }, signal,
  );
  return !file.isBinary && !file.truncated ? file.content : null;
}

async function trashRoot(workspace: string, create: boolean, signal?: AbortSignal) {
  const existing = (await readDirectory(workspace, '', signal)).find((entry) => entry.name === ROOT);
  if (!existing && !create) return false;
  if (!existing) {
    await fileCommand(workspace, 'files.createDirNoClobber', { relativePath: ROOT });
    await fileCommand(workspace, 'files.write', { relativePath: MARKER, content: MARKER_CONTENT });
  } else if (!existing.isDirectory || existing.isSymlink || await readText(workspace, MARKER, signal) !== MARKER_CONTENT) {
    throw new Error('Workspace trash is unavailable');
  }
  return true;
}

export async function trashEntries(workspace: string, signal?: AbortSignal) {
  if (!await trashRoot(workspace, false, signal)) return [];
  const bins = await readDirectory(workspace, ROOT, signal);
  const entries: TrashEntry[] = [];
  for (const bin of bins) {
    if (!bin.isDirectory || bin.isSymlink || !UUID.test(bin.name)) continue;
    const children = await readDirectory(workspace, bin.path, signal);
    if (!children.some((entry) => entry.name === 'item') ||
        !children.some((entry) => entry.name === 'receipt.json' && !entry.isDirectory && !entry.isSymlink)) continue;
    const text = await readText(workspace, join(bin.path, 'receipt.json'), signal);
    if (!text) continue;
    try {
      const { path, isDirectory, trashedAt } = JSON.parse(text) as Partial<TrashEntry>;
      if (typeof path !== 'string' || !isRelative(path) || isTrashPath(path) ||
          typeof isDirectory !== 'boolean' || typeof trashedAt !== 'number' || !Number.isFinite(trashedAt)) continue;
      entries.push({ id: bin.name, path, isDirectory, trashedAt, name: basename(path) });
    } catch {
      // An incomplete receipt has no restore action.
    }
  }
  return entries.sort((first, second) => second.trashedAt - first.trashedAt);
}

export async function moveToTrash(workspace: string, entries: Entry[], moved: (entry: Entry, trashed: TrashEntry) => void, command = 'files.rename') {
  await trashRoot(workspace, true);
  for (const entry of entries) {
    const { path, isDirectory } = entry;
    if (!isRelative(path) || isTrashPath(path)) throw new Error('Invalid workspace file');
    const trashed: TrashEntry = { id: crypto.randomUUID(), name: basename(path), path, isDirectory, trashedAt: Date.now() };
    const bin = join(ROOT, trashed.id);
    await fileCommand(workspace, 'files.createDirNoClobber', { relativePath: bin });
    // Publish the receipt first. If a move's response is lost, listing can
    // still discover the original path from the receipt beside the payload.
    await fileCommand(workspace, 'files.write', {
      relativePath: join(bin, 'receipt.json'),
      content: JSON.stringify({ path, isDirectory, trashedAt: trashed.trashedAt }),
    });
    await fileCommand(workspace, command, { oldRelativePath: path, newRelativePath: join(bin, 'item') });
    moved(entry, trashed);
  }
}

export async function restoreFromTrash(workspace: string, entry: TrashEntry) {
  if (!UUID.test(entry.id) || !isRelative(entry.path) || isTrashPath(entry.path)) throw new Error('Invalid workspace file');
  const parent = dirname(entry.path);
  const [occupied, parentExists] = await pathsExist(workspace, parent ? [entry.path, parent] : [entry.path]);
  if (occupied) return 'occupied';
  if (parent && !parentExists) return 'missing-parent';

  const bin = join(ROOT, entry.id);
  await fileCommand(workspace, 'files.rename', { oldRelativePath: join(bin, 'item'), newRelativePath: entry.path });
  // Cleanup only the receipt and its now-empty directory. A failed cleanup
  // never changes the restored file or hides an item still in Trash.
  await fileCommand(workspace, 'files.delete', { relativePath: join(bin, 'receipt.json'), recursive: false }).catch(() => {});
  await fileCommand(workspace, 'files.delete', { relativePath: bin, recursive: false }).catch(() => {});
  return 'restored';
}
