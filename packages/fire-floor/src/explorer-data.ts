const marks = {
  deleted: 'D', modified: 'M', added: 'A', untracked: 'U', renamed: 'R', copied: 'C',
} as const;
type Status = keyof typeof marks;
type GitEntry = { path: string; status: string };

export type DirectoryEntry = { name: string; isDirectory: boolean; isSymlink?: boolean };
export type Entry = DirectoryEntry & { path: string };
export type Match = { line: number; column: number; matchLength: number; lineContent: string };
export type Hit = { relativePath: string; matches: Match[] };
export type Search = { files: Hit[]; totalMatches: number; truncated: boolean };
export const basename = (path: string) => path.split('/').at(-1) ?? '';
export const dirname = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf('/')));
export const join = (parent: string, name: string) => parent ? parent + '/' + name : name;
export const within = (path: string, parent: string) => !parent || path === parent || path.startsWith(parent + '/');
export const isRelative = (path: string) => !!path && !path.includes('\\') && !/^[A-Za-z]:/.test(path)
  && path.split('/').every((part) => part && part !== '.' && part !== '..');

const priority: Record<Status, number> = { deleted: 5, modified: 4, added: 3, untracked: 3, renamed: 2, copied: 1 };

export function gitMarks(entries: GitEntry[]) {
  const files = new Map<string, Status>();
  const folders = new Map<string, Status>();
  const mark = (map: Map<string, Status>, path: string, status: Status) => {
    const before = map.get(path);
    if (!before || priority[status] > priority[before]) map.set(path, status);
  };
  for (const { path, status } of entries) {
    if (!isRelative(path) || !Object.hasOwn(marks, status)) continue;
    const known = status as Status;
    mark(files, path, known);
    if (known === 'deleted') continue;
    for (let folder = dirname(path); folder; folder = dirname(folder)) mark(folders, folder, known);
  }
  return (path: string, directory: boolean) => {
    const status = (directory ? folders : files).get(path);
    return status && { status, letter: marks[status], label: status[0].toUpperCase() + status.slice(1) };
  };
}

type World = {
  entities: ({ ref: { kind: 'fileRoot' }; entity: { rootPath: string } }
    | { ref: { kind: 'file' }; entity: { relativePath: string } }
    | { ref: { kind: 'gitStatus' }; entity: { entries: GitEntry[] } })[];
};
export async function explorerWorld(workspace: string, git: boolean, signal: AbortSignal) {
  const query = new URLSearchParams({ home: 'orca', workspace, kind: git ? 'fileRoot,file,gitStatus' : 'fileRoot,file' });
  const reply = await fetch('/api/world?' + query, { signal });
  if (!reply.ok) throw new Error('Unavailable');
  const world: World = await reply.json();
  let rootPath = '';
  let changes: GitEntry[] = [];
  const paths: string[] = [];
  for (const { ref, entity } of world.entities) {
    if (ref.kind === 'fileRoot' && 'rootPath' in entity) rootPath = entity.rootPath;
    if (ref.kind === 'file' && 'relativePath' in entity && isRelative(entity.relativePath)) paths.push(entity.relativePath);
    if (ref.kind === 'gitStatus' && 'entries' in entity && Array.isArray(entity.entries)) changes = entity.entries;
  }
  return { rootPath, paths, changes };
}

export async function fileCommand<T>(workspace: string | null, action: string, args: object = {}, signal?: AbortSignal): Promise<T> {
  const target = workspace ? { home: 'orca', kind: 'workspace', id: workspace } : undefined;
  const reply = await fetch('/api/commands', { method: 'POST', signal, headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ operation: 'invoke', action, arguments: args, target }) });
  if (!reply.ok) throw new Error('Unavailable');
  const answer: { ok: boolean; result?: { view: T } } = await reply.json();
  if (!answer.ok) throw new Error('Refused');
  return answer.result!.view;
}

export async function readDirectory(workspace: string, relativePath: string, signal?: AbortSignal, command = 'files.readDir') {
  const entries: Entry[] = [];
  const limit = 256;
  let after: { name: string; isDirectory: boolean } | undefined;
  for (;;) {
    const page: { entries: DirectoryEntry[]; hasMore: boolean } | DirectoryEntry[] =
      await fileCommand(workspace, command, { relativePath, limit, after }, signal);
    const batch = Array.isArray(page) ? page : page.entries;
    for (const entry of batch) {
      if (!isRelative(entry.name) || entry.name.includes('/')) continue;
      entries.push({ ...entry, path: join(relativePath, entry.name) });
    }
    if (Array.isArray(page) || !page.hasMore || !batch.length) break;
    const { name, isDirectory } = batch[batch.length - 1];
    if (after?.name === name && after.isDirectory === isDirectory) break;
    after = { name, isDirectory };
  }
  return entries;
}

/** Publish a dropped file only after all its bytes arrive. Orca owns no-clobber commit and host fencing. */
export async function importFile(workspace: string, parent: string, file: File) {
  if (!isRelative(file.name) || file.name.includes('/')) throw new Error('Invalid file name');
  const path = join(parent, file.name);
  const temp = join(parent, '.fire-upload-' + crypto.randomUUID());
  await fileCommand(workspace, 'files.createFile', { relativePath: temp });
  try {
    const chunkSize = 128 * 1024;
    for (let offset = 0; offset < file.size; offset += chunkSize) {
      const bytes = new Uint8Array(await file.slice(offset, offset + chunkSize).arrayBuffer());
      let binary = '';
      for (const byte of bytes) binary += String.fromCharCode(byte);
      await fileCommand(workspace, 'files.writeBytesChunk', { relativePath: temp, contentBase64: btoa(binary), append: true });
    }
    await fileCommand(workspace, 'files.commitUpload', { tempRelativePath: temp, finalRelativePath: path });
  } catch (error) {
    await fileCommand(workspace, 'files.delete', { relativePath: temp, recursive: false }).catch(() => {});
    throw error;
  }
}

export async function importEntries(workspace: string, parent: string, entries: FileSystemEntry[]) {
  for (const entry of entries) {
    if (!isRelative(entry.name) || entry.name.includes('/')) throw new Error('Invalid file name');
    if (entry.isFile) {
      const file = await new Promise<File>((resolve, reject) => (entry as FileSystemFileEntry).file(resolve, reject));
      await importFile(workspace, parent, file);
    } else if (entry.isDirectory) {
      const path = join(parent, entry.name);
      await fileCommand(workspace, 'files.createDirNoClobber', { relativePath: path });
      const reader = (entry as FileSystemDirectoryEntry).createReader();
      for (;;) {
        const batch = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject));
        if (!batch.length) break;
        await importEntries(workspace, path, batch);
      }
    }
  }
}

export function topLevelEntries(entries: Entry[]) {
  return entries.filter((entry) => !entries.some((parent) =>
    parent !== entry && parent.isDirectory && within(entry.path, parent.path)));
}

export async function copyEntry(workspace: string, entry: Entry, destination: string, command = 'files.copy') {
  if (entry.isSymlink) throw new Error('Cannot copy a symlink');
  const copyFile = (sourceRelativePath: string, destinationRelativePath: string) =>
    fileCommand(workspace, command, { sourceRelativePath, destinationRelativePath });
  if (!entry.isDirectory) return copyFile(entry.path, destination);

  // Orca copies individual files with no clobber. Stage the tree beside its
  // destination, then publish it with Orca's no-clobber rename.
  const temp = join(dirname(destination), '.fire-copy-' + crypto.randomUUID());
  await fileCommand(workspace, 'files.createDirNoClobber', { relativePath: temp });
  const copyChildren = async (from: string, to: string) => {
    for (const child of await readDirectory(workspace, from)) {
      if (child.isSymlink) throw new Error('Cannot copy a symlink');
      const childDestination = join(to, child.name);
      if (child.isDirectory) {
        await fileCommand(workspace, 'files.createDirNoClobber', { relativePath: childDestination });
        await copyChildren(child.path, childDestination);
      } else await copyFile(child.path, childDestination);
    }
  };
  try {
    await copyChildren(entry.path, temp);
    await fileCommand(workspace, 'files.rename', { oldRelativePath: temp, newRelativePath: destination });
  } catch (error) {
    await fileCommand(workspace, 'files.delete', { relativePath: temp, recursive: true }).catch(() => {});
    throw error;
  }
}

export async function pathsExist(workspace: string, relativePaths: string[]) {
  const results = await fileCommand<{ exists?: boolean }[]>(workspace, 'files.pathsExist', { relativePaths });
  if (results.length !== relativePaths.length || results.some((result) => typeof result.exists !== 'boolean')) {
    throw new Error('Could not check the destination');
  }
  return results.map(({ exists }) => exists);
}
