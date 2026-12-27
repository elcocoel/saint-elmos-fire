'use client';

import { FINGER_HOLD } from '@elmo/ui/finger-hold';
import { openEventStream } from '@elmo/ui/event-streams';
import { useReadingPreferences } from '@elmo/ui/reading-preferences';
import { FileTypeIcon } from '@elmo/files/orca/components/FileTypeIcon';

import { useScopedCommands } from '@elmo/surface/keys';
import { fail, ok } from '@elmo/surface/command-kit';
import type { CallContext } from '@elmo/surface/actions';
import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';
import { createPortal } from 'react-dom';
import { CaretRight, DotsThree, FolderSimple, X } from '@phosphor-icons/react';
import { CloseButton } from '@elmo/ui/CloseButton';
import { useDismiss } from '@elmo/ui/dismiss';
import { focusOpened } from '@elmo/ui/finger-focus';
import { TreeGlyph, TreeHeader, TreeMenu, TreeNodes, TreeNotice, TreeQuery, TreePicker, TreeTool as Tool, treeMenuAt,
  type TreeMenuItem as Item, type TreeMenuState as Menu, type TreeQuerySpec, type TreeToolSpec } from '@elmo/side-pane/TreeView';
import { actionsAt, treeRows, type TreeActionSpec, type TreeIcon, type TreeRow, type TreeStates } from '@elmo/side-pane/tree';
import { fileAction, fileRawUrl, workspaceFileOwner } from '@elmo/files/files-api';
import type { HomeSectionViewProps } from '@elmo/side-pane/HomeSections';
import { refusal } from '@elmo/side-pane/view-command';
import { ExplorerContext } from './explorer-context';
import { OpenInContext } from './appearance/open-in-api';
import { basename, copyEntry, dirname, explorerWorld, fileCommand, gitMarks, importEntries, importFile, isRelative, join, pathsExist, readDirectory, topLevelEntries, within,
  type Entry, type Hit, type Match, type Search } from './explorer-data';
import { isTrashPath, moveToTrash, restoreFromTrash, trashEntries, type TrashEntry } from './explorer-trash';

export type DirectoryTreeDescription = {
  version: 1; home: string; section: string; kind: 'tree';
  header: { title: string; tools: TreeToolSpec[]; root: { label: string; all: string; reset: string };
    queryLabel: string; queries: TreeQuerySpec[] };
  source: { kind: 'directory'; key: 'path'; title: 'name'; branch: 'isDirectory'; order: 'branches-first' | 'name';
    commands: { children: string; query: string; watch: string; roots: string; ignored: string } };
  nodes: { branch: { icon: TreeIcon; expandedIcon: TreeIcon }; leaf: { icon: TreeIcon; open: 'file' } };
  actions: readonly (TreeActionSpec & { target?: 'workspace' | 'none' })[];
  states: TreeStates;
};
type Edit = { kind: 'file' | 'folder' | 'rename' | 'copy'; parent: string; entry?: Entry; value: string };
type Confirm = { entries: Entry[]; anchor: HTMLElement; after?: (trashed?: TrashEntry) => void; toTrash?: boolean };
type Rename = { action: 'files.rename'; args: { oldRelativePath: string; newRelativePath: string } };
type Copy = { action: 'files.copy'; entry: Entry; destination: string };
type FileChange = Rename | Copy | { action: 'files.createFile' | 'files.createDirNoClobber'; args: { relativePath: string } };
/** ``trashed``: where Undo put the item this operation made, for Redo to bring back. */
type Operation = { undo: FileChange | Entry; redo: FileChange; trashed?: TrashEntry };
type Filters = { caseSensitive: boolean; wholeWord: boolean; useRegex: boolean; includePattern: string; excludePattern: string };
const initialFilters: Filters = { caseSensitive: false, wholeWord: false, useRegex: false, includePattern: '', excludePattern: '' };
const newName = { file: 'New File', folder: 'New Folder', rename: 'Rename', copy: 'Duplicate' };
const copyName = ({ name, isDirectory }: Entry) => {
  const dot = isDirectory ? -1 : name.lastIndexOf('.');
  return dot > 0 ? name.slice(0, dot) + ' copy' + name.slice(dot) : name + ' copy';
};
const isMarkdown = (path: string) => /\.(?:md|mdx|markdown)$/i.test(path);
const collate = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

function DeleteConfirm({ request, close, remove }: { request: Confirm; close: () => void; remove: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const cancel = () => { close(); request.anchor.focus({ preventScroll: true }); };
  useDismiss(true, cancel, [ref]);
  useLayoutEffect(() => { ref.current?.focus({ preventScroll: true }); }, []);
  const target = request.entries.length > 1 ? request.entries.length + ' items' : '“' + request.entries[0].name + '”';
  const action = request.toTrash ? 'Move to Trash' : 'Delete';
  return createPortal(<div className="fm-explorer-confirm-frame">
    <div ref={ref} role="alertdialog" aria-label={request.toTrash ? 'Move files to Trash' : 'Delete files'} tabIndex={-1}
      className="fm-close-confirm fm-explorer-confirm">
      <span>{request.toTrash ? `Move ${target} to Trash?` : `Permanently delete ${target}?`}</span>
      <button type="button" className="fm-overlay-control fm-overlay-control--danger" data-surface-human-only="" onClick={remove}>{action}</button>
      <CloseButton small onClose={cancel} />
    </div>
  </div>, document.body);
}

export function WorkspaceExplorer(props: HomeSectionViewProps & { description: DirectoryTreeDescription }) {
  if (!props.workspace) return <p className="fm-world-note">{props.description.states.noRoot}</p>;
  return <Explorer key={props.workspace.id} {...props} workspace={props.workspace} />;
}

function Explorer({ workspace, projectName, description, section }: HomeSectionViewProps & {
  workspace: NonNullable<HomeSectionViewProps['workspace']>; description: DirectoryTreeDescription;
}) {
  const { header, source, nodes, actions, states } = description;
  const binding = (key: string) => actions.find(action => action.id === key);
  const dispatch = (key: string, args: object) => {
    const action = binding(key);
    if (!action?.command) return Promise.reject(new Error('Unavailable'));
    return fileCommand(action.target === 'none' ? null : id, action.command, args);
  };
  const host = useContext(ExplorerContext);
  const openIn = useContext(OpenInContext);
  const id = workspace.id;
  const git = workspace.kind !== 'folder' && !id.startsWith('folder:');
  const title = projectName || workspace.name;
  const clipboard = host?.clipboard?.workspace === id ? host.clipboard : null;
  const owner = workspaceFileOwner(id);
  const local = !workspace.railSsh;
  const panel = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const refreshTimer = useRef<ReturnType<typeof setTimeout>>();
  const [revision, setRevision] = useState(0);
  const refresh = () => setRevision((value) => value + 1);
  const [world, setWorld] = useState<Awaited<ReturnType<typeof explorerWorld>>>();
  const [directories, setDirectories] = useState(new Map<string, Entry[] | null>());
  const directoryRequests = useRef(new Map<string, { revision: number; abort: AbortController }>());
  const [expanded, setExpanded] = useState<string[]>([]);
  const [root, setRoot] = useState('');
  const [sparse, setSparse] = useState<string[]>([]);
  const [selection, setSelection] = useState<string[]>([]);
  const [cursor, setCursor] = useState('');
  const [revealPath, setRevealPath] = useState('');
  const [mode, setMode] = useState<'names' | 'contents'>(section.id === 'workspace-search' ? 'contents' : 'names');
  const [names, setNames] = useState('');
  const [contents, setContents] = useState('');
  const [filters, setFilters] = useState(initialFilters);
  const [showGlobs, setShowGlobs] = useState(false);
  const [search, setSearch] = useState<{ key: string; result?: Search }>();
  const [closedHits, setClosedHits] = useState<string[]>([]);
  const [dotfiles, setDotfiles] = useState(false);
  const { gitIgnored } = useReadingPreferences();
  const [ignoredOverride, setShowIgnored] = useState<boolean>();
  const showIgnored = ignoredOverride ?? gitIgnored;
  const [ignored, setIgnored] = useState(new Set<string>());
  const [menu, setMenu] = useState<Menu | null>(null);
  const [edit, setEdit] = useState<Edit | null>(null);
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [trashOpen, setTrashOpen] = useState(false);
  const [trash, setTrash] = useState<TrashEntry[] | null>();
  useEffect(() => {
    if (!trashOpen) return;
    const abort = new AbortController();
    void trashEntries(id, abort.signal).then((entries) => {
      if (!abort.signal.aborted) setTrash(entries);
    }).catch(() => { if (!abort.signal.aborted) setTrash(null); });
    return () => abort.abort();
  }, [id, trashOpen, revision]);
  const writing = useRef(false);
  const [undo, setUndo] = useState<Operation[]>([]);
  const [redo, setRedo] = useState<Operation[]>([]);
  const drag = useRef<Entry>();

  useEffect(() => {
    const abort = new AbortController();
    void explorerWorld(id, git, abort.signal).then((value) => { if (!abort.signal.aborted) setWorld(value); }).catch(() => {});
    return () => abort.abort();
  }, [id, git, revision]);

  useEffect(() => {
    if (!git) return;
    const abort = new AbortController();
    void fileCommand<{ worktree?: { sparseDirectories?: string[] } }>(id, source.commands.roots, {}, abort.signal)
      .then(({ worktree }) => { if (!abort.signal.aborted) setSparse(worktree?.sparseDirectories?.filter(isRelative) ?? []); })
      .catch(() => {});
    return () => abort.abort();
  }, [git, id, revision, source.commands.roots]);

  useEffect(() => {
    const abort = new AbortController();
    let watch: EventSource | undefined;
    const queueRefresh = () => {
      clearTimeout(refreshTimer.current);
      refreshTimer.current = setTimeout(refresh, 160);
    };
    void fileCommand<{ url: string }>(id, source.commands.watch, {}, abort.signal).then(({ url }) => {
      if (abort.signal.aborted) return;
      watch = openEventStream(url);
      watch.onmessage = ({ data }) => {
        const frame = JSON.parse(data);
        if (frame.type === 'ready' || frame.type === 'changed') queueRefresh();
      };
    }).catch(() => {});
    window.addEventListener('focus', queueRefresh);
    return () => {
      abort.abort();
      watch?.close();
      clearTimeout(refreshTimer.current);
      window.removeEventListener('focus', queueRefresh);
    };
  }, [id, source.commands.watch]);

  useEffect(() => {
    const requests = directoryRequests.current;
    for (const path of new Set([root, ...expanded])) {
      const current = requests.get(path);
      if (current?.revision === revision) continue;
      current?.abort.abort();
      const abort = new AbortController();
      requests.set(path, { revision, abort });
      const put = (rows: Entry[] | null) => {
        if (!abort.signal.aborted) setDirectories((prev) => new Map(prev).set(path, rows));
      };
      void readDirectory(id, path, abort.signal, source.commands.children).then(put, () => put(null));
    }
  }, [id, root, expanded, revision, source.commands.children]);
  useEffect(() => {
    const requests = directoryRequests.current;
    return () => {
      for (const request of requests.values()) request.abort.abort();
      requests.clear();
    };
  }, []);

  useEffect(() => {
    if (!revealPath) return;
    const row = panel.current?.querySelector<HTMLElement>('[data-explorer-path="' + CSS.escape(revealPath) + '"]');
    if (row) {
      row.scrollIntoView({ block: 'nearest' });
      row.focus({ preventScroll: true });
      setRevealPath('');
    }
  }, [revealPath, directories, mode]);

  useEffect(() => {
    if (!git || showIgnored) return;
    const paths = [...new Set([...directories.values()].flatMap((rows) => rows?.map((row) => row.path) ?? []))]
      .filter((path) => !path.startsWith('.git/'));
    const abort = new AbortController();
    const batches = Array.from({ length: Math.ceil(paths.length / 100) }, (_, i) => paths.slice(i * 100, (i + 1) * 100));
    void Promise.all(batches.map((batch) => fileCommand<string[]>(id, source.commands.ignored, { paths: batch }, abort.signal)))
      .then((results) => {
        if (!abort.signal.aborted) setIgnored(new Set(results.flat().map((path) => path.replace(/\/$/, ''))));
      }).catch(() => {});
    return () => abort.abort();
  }, [directories, git, id, showIgnored, source.commands.ignored]);

  const query = contents.trim();
  const includes = filters.includePattern;
  const searchKey = JSON.stringify([query, includes, filters, revision]);
  useEffect(() => {
    if (mode !== 'contents' || !query) return;
    const abort = new AbortController();
    const timer = setTimeout(() => {
      void fileCommand<Search>(id, source.commands.query, {
        ...filters, includePattern: includes, query, maxResults: 400,
      }, abort.signal).then((result) => {
        if (!abort.signal.aborted) setSearch({ key: searchKey, result });
      }).catch(() => { if (!abort.signal.aborted) setSearch({ key: searchKey }); });
    }, 180);
    return () => { clearTimeout(timer); abort.abort(); };
  }, [filters, id, includes, mode, query, searchKey, source.commands.query]);

  const marks = useMemo(() => gitMarks(world?.changes ?? []), [world]);
  const filter = names.trim().toLowerCase();
  const visible = (entry: Entry) => !isTrashPath(entry.path) && (dotfiles || !entry.path.split('/').some((part) => part.startsWith('.')))
    && (showIgnored || !ignored.has(entry.path));
  const matchedPaths = useMemo(() => {
    const matches = new Map<string, Entry>();
    if (!filter) return matches;
    for (const path of world?.paths ?? []) {
      if (within(path, root) && path.slice(root ? root.length + 1 : 0).toLowerCase().includes(filter))
        matches.set(path, { path, name: basename(path), isDirectory: false });
    }
    for (const [folder, rows] of directories) {
      if (directoryRequests.current.get(folder)?.revision !== revision) continue;
      for (const row of rows ?? []) {
        if (within(row.path, root) && row.path !== root && row.path.slice(root ? root.length + 1 : 0).toLowerCase().includes(filter)) matches.set(row.path, row);
      }
    }
    return matches;
  }, [directories, filter, revision, root, world]);
  const sortEntries = (a: Entry, b: Entry) => (source.order === 'branches-first' ? Number(b.isDirectory) - Number(a.isDirectory) : 0)
    || collate.compare(a.name, b.name);
  const tree = treeRows(root, path => filter ? (path === root ? [...matchedPaths.values()] : undefined) : directories.get(path),
    entry => entry[source.key], entry => entry[source.branch], filter ? [] : expanded, visible, sortEntries);
  const rows = filter ? tree.map(row => ({ ...row, parent: dirname(row.key), open: row.branch && expanded.includes(row.key) })) : tree;
  const ordered = rows.map(row => row.node);

  const absolute = (path: string) => {
    const base = world?.rootPath || workspace.path;
    return base ? base.replace(/[\\/]$/, '') + (path ? '/' + path : '') : path;
  };
  const copyText = (text: string) => {
    void navigator.clipboard.writeText(text).then(() => setNote('Copied to clipboard.'))
      .catch(() => setNote('Fire could not copy to the clipboard.'));
  };
  const openNative = (path: string, how: 'default' | 'reveal') => {
    void fileAction(owner, path, how).then((error) => { if (error) setNote(error); });
  };
  const open = (path: string, options: { line?: number; column?: number; mode?: 'preview' | 'source' } = {}) =>
    host?.open({ workspace: id, path, ...options });
  const mutate = async (operation: () => Promise<unknown>, failure: string) => {
    if (writing.current) return false;
    writing.current = true;
    setBusy(true);
    setNote('');
    try {
      await operation();
      refresh();
      return true;
    } catch (refused) {
      setNote(refusal(refused, failure));
      refresh();
      return false;
    } finally {
      writing.current = false;
      setBusy(false);
    }
  };
  const remember = (redo: FileChange, undo: Operation['undo']) => {
    setUndo((previous) => [...previous, { undo, redo }]);
    setRedo([]);
  };
  const saveChange = async (change: FileChange) => {
    if (change.action === 'files.copy') {
      await copyEntry(id, change.entry, change.destination, binding('duplicate')?.command);
      return;
    }
    const action = change.action === 'files.rename' ? 'rename' : change.action === 'files.createFile' ? 'newFile' : 'newFolder';
    await dispatch(action, change.args);
    if (change.action === 'files.rename') {
      const { oldRelativePath, newRelativePath } = change.args;
      host?.move(id, oldRelativePath, newRelativePath, world?.rootPath || workspace.path || undefined);
      const remap = (path: string) => within(path, oldRelativePath) ? newRelativePath + path.slice(oldRelativePath.length) : path;
      setExpanded((paths) => paths.map(remap));
      setSelection((paths) => paths.map(remap));
      setCursor(remap);
    }
  };
  const renameChange = (oldRelativePath: string, newRelativePath: string): Rename => ({
    action: 'files.rename', args: { oldRelativePath, newRelativePath },
  });
  /** The item Undo put in Trash comes back as it was then; one no longer there is made again. */
  const redoChange = async (change: FileChange, trashed?: TrashEntry) => {
    if (!trashed || !(await trashEntries(id)).some((entry) => entry.id === trashed.id)) return saveChange(change);
    if (await restoreFromTrash(id, trashed) !== 'restored') throw new Error('Its place is taken');
  };
  const applyHistory = async (direction: 'undo' | 'redo', anchor: HTMLElement) => {
    const reversing = direction === 'undo';
    const operation = (reversing ? undo : redo).at(-1);
    if (!operation || writing.current) return;
    const advance = (trashed?: TrashEntry) => {
      const pop = reversing ? setUndo : setRedo;
      const push = reversing ? setRedo : setUndo;
      pop((previous) => previous.slice(0, -1));
      push((previous) => [...previous, { ...operation, trashed }]);
    };
    const change = operation[direction];
    if ('path' in change) {
      setConfirm({ entries: [change], anchor, after: advance, toTrash: true });
    } else if (await mutate(() => reversing ? saveChange(change) : redoChange(change, operation.trashed), reversing ? 'Fire could not undo that change.' : 'Fire could not redo that change.')) {
      advance();
    }
  };
  const rootAt = (path: string) => {
    setRoot(path); setExpanded([]); setSelection([]); setCursor(''); setNames(''); setContents('');
  };
  const showTreeFile = (path: string) => {
    const parent = dirname(path);
    const parents: string[] = [];
    for (let folder = parent; folder; folder = dirname(folder)) parents.unshift(folder);
    setRoot(''); setExpanded(parents); setNames(''); setMode('names'); setSelection([path]); setCursor(path); setRevealPath(path);
  };
  const expand = (path: string) => setExpanded((prev) => prev.includes(path)
    ? prev.filter((folder) => !within(folder, path)) : [...prev, path]);
  const start = (kind: Edit['kind'], parent: string, entry?: Entry) => {
    setEdit({ kind, parent, entry, value: kind === 'copy' && entry ? copyName(entry) : entry?.name ?? '' });
  };
  const saveEdit = async () => {
    if (!edit) return;
    const name = edit.value.trim();
    if (!isRelative(name) || name.includes('/')) {
      setNote('Enter a file or folder name.'); return;
    }
    const path = join(edit.parent, name);
    const entry = edit.entry;
    if ((edit.kind === 'rename' || edit.kind === 'copy') && !entry) return;
    if (edit.kind === 'rename' && entry?.path === path) { setEdit(null); return; }
    const change: FileChange = edit.kind === 'rename' && entry ? renameChange(entry.path, path)
      : edit.kind === 'copy' && entry ? { action: 'files.copy', entry, destination: path }
        : { action: edit.kind === 'folder' ? 'files.createDirNoClobber' : 'files.createFile', args: { relativePath: path } };
    if (!await mutate(() => saveChange(change), 'Fire could not save that name. Check that it is available.')) return;
    remember(change, edit.kind === 'rename' && entry ? renameChange(path, entry.path)
      : { path, name, isDirectory: edit.kind === 'folder' || !!edit.entry?.isDirectory });
    setEdit(null);
    if (edit.parent !== root) setExpanded((prev) => [...new Set([...prev, edit.parent])]);
    setSelection([path]); setCursor(path);
    if (edit.kind === 'file') open(path, { mode: 'source' });
  };

  const openMenu = (event: MouseEvent<HTMLElement> | KeyboardEvent<HTMLElement>, label: string, items: Item[]) =>
    setMenu(treeMenuAt(event, label, items));
  const download = (entry: Entry) => {
    const link = document.createElement('a');
    link.href = entry.isDirectory
      ? '/api/orca/workspace-file/archive?' + new URLSearchParams({ workspace: id, path: entry.path })
      : fileRawUrl(owner, entry.path);
    link.download = entry.isDirectory ? entry.name + '.zip' : entry.name;
    link.click();
  };
  const openTerminal = (path: string) => {
    void dispatch('terminal', { cwd: absolute(path) }).then(() => setNote('Terminal opened in Orca.'))
      .catch((refused) => setNote(refusal(refused, 'Orca could not open a terminal in this folder.')));
  };
  const addProject = (path: string) => {
    void dispatch('project', { path: absolute(path), kind: 'folder' }).then(() => setNote('Project added.'))
      .catch((refused) => setNote(refusal(refused, 'Orca could not add this folder as a project.')));
  };
  const acceptDrop = (event: React.DragEvent, parent: string) => {
    const files = Array.from(event.dataTransfer.files);
    const entries = Array.from(event.dataTransfer.items).map((item) => item.webkitGetAsEntry?.()).filter((entry): entry is FileSystemEntry => Boolean(entry));
    if (files.length || entries.length) {
      event.preventDefault();
      event.stopPropagation();
      void mutate(async () => {
        if (entries.length) await importEntries(id, parent, entries);
        else for (const file of files) await importFile(id, parent, file);
      }, 'Some items could not be imported. Check the file list and try again.');
      return;
    }
    const source = drag.current;
    if (!source) return;
    event.preventDefault();
    event.stopPropagation();
    if (within(parent, source.path)) return;
    const destination = join(parent, source.name);
    if (destination === source.path) return;
    const change = renameChange(source.path, destination);
    void mutate(() => saveChange(change), 'Fire could not move that item.').then((success) => {
      if (success) remember(change, renameChange(destination, source.path));
    });
  };
  const allowDrop = (event: React.DragEvent) => {
    if (busy || !drag.current && !event.dataTransfer.types.includes('Files')) return;
    event.preventDefault();
  };
  const rememberClipboard = (mode: 'copy' | 'cut', entries: Entry[]) => {
    if (writing.current) return;
    host?.setClipboard({ workspace: id, mode, entries: topLevelEntries(entries) });
    setNote(mode === 'copy' ? 'Copied to Fire’s clipboard.' : 'Cut to Fire’s clipboard.');
  };
  const paste = async (parent: string) => {
    if (!clipboard) return;
    const { entries, mode } = clipboard;
    let failure = '';
    const moved = new Set<string>();
    const success = await mutate(async () => {
      if (entries.some((entry) => entry.isDirectory && within(parent, entry.path))) {
        failure = 'A folder can’t be pasted inside itself.';
        throw new Error(failure);
      }
      const plan = entries.flatMap((entry) => {
        const destination = join(parent, entry.name);
        if (destination !== entry.path) return [{ entry, destination }];
        if (mode === 'cut') return [];
        return [{ entry, destination: join(parent, copyName(entry)) }];
      });
      const destinations = plan.map(({ destination }) => destination);
      if (new Set(destinations).size !== destinations.length ||
          (destinations.length && (await pathsExist(id, destinations)).some(Boolean))) {
        failure = 'This folder already has an item with that name.';
        throw new Error(failure);
      }
      for (const { entry, destination } of plan) {
        if (mode === 'copy') {
          const change: Copy = { action: 'files.copy', entry, destination };
          await saveChange(change);
          remember(change, { ...entry, path: destination, name: basename(destination) });
        } else {
          const change = renameChange(entry.path, destination);
          await saveChange(change);
          remember(change, renameChange(destination, entry.path));
          moved.add(entry.path);
        }
      }
    }, 'Fire could not paste every item. Check the destination.');
    if (moved.size) host?.setClipboard((current) => {
      if (current !== clipboard) return current;
      const entries = current.entries.filter((entry) => !moved.has(entry.path));
      return entries.length ? { ...current, entries } : null;
    });
    if (failure) setNote(failure);
    if (success && parent !== root) setExpanded((previous) => [...new Set([...previous, parent])]);
  };

  const askDelete = (entries: Entry[], anchor: HTMLElement, toTrash = false) => setConfirm({
    entries: topLevelEntries(entries), toTrash,
    anchor,
  });
  const remove = async () => {
    if (!confirm || busy) return;
    const { entries, after, toTrash } = confirm;
    setConfirm(null);
    const closeFile = (entry: Entry) => host?.remove(id, entry.path, world?.rootPath || workspace.path || undefined);
    let trashed: TrashEntry | undefined;
    const success = await mutate(async () => {
      if (toTrash) await moveToTrash(id, entries, (entry, kept) => { trashed = kept; closeFile(entry); }, binding('moveToTrash')?.command);
      else for (const entry of entries) {
        await dispatch('delete', { relativePath: entry.path, recursive: entry.isDirectory });
        closeFile(entry);
      }
    }, toTrash ? 'Fire could not move every item to Trash. Check the file list.'
      : 'Fire could not delete every selected item. Check the file list.');
    if (success) after?.(trashed);
    setSelection([]);
  };
  const restore = (entry: TrashEntry) => {
    void mutate(async () => {
      const outcome = await restoreFromTrash(id, entry);
      if (outcome === 'occupied') setNote('The original folder already has an item with that name.');
      if (outcome === 'missing-parent') setNote('The original folder is missing. Create or restore it first.');
    }, 'Fire could not restore this item.');
  };
  type Behavior = Omit<Item, 'label'>;
  const rootItems = (anchor: HTMLElement): Item[] => {
    const available: Record<string, Behavior | false | undefined> = {
      undo: !!undo.length && { action: () => void applyHistory('undo', anchor) },
      redo: !!redo.length && { action: () => void applyHistory('redo', anchor) },
      trash: { action: () => { setTrashOpen(true); setNote(''); } },
      paste: { disabled: !clipboard || busy, action: () => void paste(root) },
      newFile: { action: () => start('file', root) },
      newFolder: { action: () => start('folder', root) },
      dotfiles: { checked: dotfiles, action: () => setDotfiles(!dotfiles) },
      ignored: git && { checked: showIgnored, action: () => setShowIgnored(!showIgnored) },
      back: !!root && { action: () => rootAt('') },
      terminal: { action: () => openTerminal(root) },
      openManager: local && { action: () => openNative(root, 'default') },
    };
    return actionsAt(actions, 'root', ({ id, label }) => {
      const behavior = available[id];
      return behavior ? { label, ...behavior } : undefined;
    });
  };
  const contextItems = (entry: Entry, targets: Entry[], anchor: HTMLElement): Item[] => {
    const single = targets.length === 1;
    const parent = dirname(entry.path);
    const available: Record<string, Behavior | false | undefined> = {
      copy: { disabled: !host || busy, action: () => rememberClipboard('copy', targets) },
      cut: { disabled: !host || busy, action: () => rememberClipboard('cut', targets) },
      paste: { disabled: !clipboard || busy, action: () => void paste(entry.isDirectory ? entry.path : parent) },
      newFile: single && { action: () => start('file', entry.path) },
      newFolder: single && { action: () => start('folder', entry.path) },
      root: single && { action: () => rootAt(entry.path) },
      terminal: single && { action: () => openTerminal(entry.path) },
      downloadFolder: single && { action: () => download(entry) },
      project: single && local && absolute(entry.path) !== entry.path && { action: () => addProject(entry.path) },
      find: single && { action: () => {
        rootAt(entry.path); setFilters({ ...filters, includePattern: entry.path + '/**' }); setMode('contents');
        focusOpened(() => input.current?.focus());
      } },
      collapse: single && expanded.includes(entry.path) && { action: () => expand(entry.path) },
      source: single && { action: () => open(entry.path, { mode: 'source' }) },
      preview: single && isMarkdown(entry.path) && { action: () => open(entry.path, { mode: 'preview' }) },
      native: single && local && { action: () => openNative(entry.path, 'default') },
      download: single && { action: () => download(entry) },
      copyPath: { action: () => copyText(targets.map(row => absolute(row.path)).join('\n')) },
      copyRelative: { action: () => copyText(targets.map(row => row.path).join('\n')) },
      reveal: single && local && { action: () => openNative(entry.path, 'reveal') },
      duplicate: single && { action: () => start('copy', parent, entry) },
      rename: single && { action: () => start('rename', parent, entry) },
      draft: !!host?.addToDraft && { action: () => targets.forEach(row => host.addToDraft?.(row.path, id)) },
      moveToTrash: { disabled: busy, action: () => askDelete(targets, anchor, true) },
      delete: { action: () => askDelete(targets, anchor) },
    };
    const menu = actionsAt(actions, entry.isDirectory ? 'branch' : 'leaf', ({ id, label, plural }) => {
      const behavior = available[id];
      return behavior ? { label: single ? label : plural ?? label, ...behavior } : undefined;
    });
    if (single && local && openIn) menu.push({ label: 'Open in…',
      action: () => openIn({ workspace: id, path: entry.path, label: entry.name, anchor }) });
    return menu;
  };
  const selectedRows = (entry: Entry) => selection.includes(entry.path) ? ordered.filter((value) => selection.includes(value.path)) : [entry];
  const entryMenu = (event: MouseEvent<HTMLButtonElement> | KeyboardEvent<HTMLButtonElement>, entry: Entry) => {
    const targets = selectedRows(entry);
    setSelection(targets.map((row) => row.path)); setCursor(entry.path);
    openMenu(event, entry.name, contextItems(entry, targets, event.currentTarget));
  };
  const choose = (entry: Entry, event: MouseEvent<HTMLButtonElement>) => {
    if (event.metaKey || event.ctrlKey) {
      setSelection((prev) => prev.includes(entry.path) ? prev.filter((path) => path !== entry.path) : [...prev, entry.path]);
    } else if (event.shiftKey && cursor) {
      const bounds = [ordered.findIndex((item) => item.path === cursor), ordered.indexOf(entry)].sort((a, b) => a - b);
      setSelection(ordered.slice(Math.max(0, bounds[0]), bounds[1] + 1).map((item) => item.path));
    } else {
      setSelection([entry.path]);
      if (entry.isDirectory) filter ? rootAt(entry.path) : expand(entry.path);
      else if (nodes.leaf.open === 'file') open(entry.path);
    }
    setCursor(entry.path);
  };
  // The explorer's keys run these commands (the window as data). A row's key acts on that row (and the
  // rows selected with it); an agent's call on the row the explorer's cursor is on.
  const rowOf = (context: CallContext): { entry: Entry; element: HTMLElement } | null => {
    const at = (context.key ? context.key.target : document.activeElement)?.closest?.<HTMLElement>('[data-explorer-path]');
    const path = at?.dataset.explorerPath ?? (context.key ? undefined : cursor);
    const entry = path ? ordered.find((item) => item.path === path) : undefined;
    const element = at ?? (entry ? panel.current?.querySelector<HTMLElement>(`[data-explorer-path="${CSS.escape(entry.path)}"]`) ?? null : null);
    // A key acts only from a row of the tree itself, as its own key handler did.
    if (!entry || !element || (context.key && context.key.target !== element)) return null;
    return { entry, element };
  };
  const onRow = (run: (row: { entry: Entry; element: HTMLElement }, args: Record<string, unknown>) => boolean | void, said: string) =>
    (args: Record<string, unknown>, context: CallContext) => {
      const row = rowOf(context);
      if (!row) return fail('unavailable', 'No file in the explorer has the keyboard.');
      if (run(row, args) === false) return fail('unavailable', 'Nothing to do here.');
      return ok({ said });
    };
  const history = (direction: 'undo' | 'redo') => (_args: Record<string, unknown>, context: CallContext) => {
    const at = (context.key ? context.key.target : document.activeElement) as HTMLElement | null;
    if (!at?.closest('.fm-explorer') || at.matches('input, textarea, [contenteditable]') || trashOpen || edit || confirm) {
      return fail('unavailable', 'The explorer has no file operation to take back now.');
    }
    void applyHistory(direction, at);
    return ok({ said: direction === 'undo' ? 'The last file operation is undone.' : 'The file operation is done again.' });
  };
  useScopedCommands('explorer', panel, {
    'explorer.copyPath': { description: 'Copy the path of the explorer’s file (and the files selected with it): its full path, or with relative, its path in the workspace (Copy File Path, Copy Relative File Path).',
      properties: { relative: { type: 'boolean', description: 'The path in the workspace.' } },
      run: onRow(({ entry }, args) => { const rows = selectedRows(entry); copyText(rows.map(row => args.relative ? row.path : absolute(row.path)).join('\n')); }, 'The path is copied.') },
    'explorer.copy': { description: 'Copy the explorer’s file (and the files selected with it) to paste elsewhere in the tree (Copy Files).',
      run: onRow(({ entry }) => { rememberClipboard('copy', selectedRows(entry)); }, 'The files are copied.') },
    'explorer.cut': { description: 'Cut the explorer’s file (and the files selected with it) to move with the next paste (Cut Files).',
      run: onRow(({ entry }) => { rememberClipboard('cut', selectedRows(entry)); }, 'The files are cut.') },
    'explorer.paste': { description: 'Paste the copied or cut files into the explorer’s folder (Paste Files).',
      run: (args, context) => {
        const row = rowOf(context)?.entry;
        // Git, the shell and agent apps act on hidden files unasked: the user's own to put there (engine agent_arguments.py).
        const hidden = (moved: Entry) => `${row!.path}/${moved.name}`.split('/').some((part) => part.startsWith('.'));
        if (context.origin === 'agent' && row && clipboard?.entries.some(hidden)) return fail('user_only', 'A hidden file is the user’s own to paste here: ask the user to.');
        return onRow(({ entry }) => { if (!clipboard) return false; void paste(entry.isDirectory ? entry.path : dirname(entry.path)); }, 'The files are pasted.')(args, context);
      } },
    'explorer.rename': { description: 'Open the explorer’s file name for the user to type (Rename File).',
      run: onRow(({ entry }) => { start('rename', dirname(entry.path), entry); }, 'The file’s name is open to type.') },
    'explorer.delete': { description: 'Ask the user to move the explorer’s file (and the files selected with it) to the workspace’s Trash, or with permanently, to delete them for good (Move File to Trash, Delete File Permanently). The user answers.',
      properties: { permanently: { type: 'boolean', description: 'Delete for good instead of the Trash.' } },
      run: onRow(({ entry, element }, args) => { askDelete(selectedRows(entry), element, !args.permanently); }, 'The user is asked.') },
    'explorer.undo': { description: 'Take back the explorer’s last file operation (Undo File Operation).', run: history('undo') },
    'explorer.redo': { description: 'Do the explorer’s file operation that was taken back again (Redo File Operation).', run: history('redo') },
  });

  function explorerGlyph(path: string, directory: boolean, openFolder = false) {
    const base = directory ? openFolder ? nodes.branch.expandedIcon : nodes.branch.icon : nodes.leaf.icon;
    return <>
      <TreeGlyph icon={base} className="fm-explorer-builtin-icon" />
      {directory ? <FolderSimple aria-hidden className="fm-explorer-type-icon" weight={openFolder ? 'fill' : 'regular'} />
        : <FileTypeIcon filePath={path} className="fm-explorer-type-icon" />}
    </>;
  }

  const row = ({ node: entry, open: expandedHere }: TreeRow<Entry>) => {
    const mark = marks(entry.path, entry.isDirectory);
    return {
      label: entry[source.title], title: entry.path, caption: filter ? dirname(entry.path) : undefined,
      glyph: explorerGlyph(entry.path, entry.isDirectory, expandedHere),
      selected: selection.includes(entry.path),
      mark: mark ? { text: mark.letter, label: mark.label } : undefined,
      button: {
        'data-explorer-path': entry.path, 'data-cut': clipboard?.mode === 'cut' && clipboard.entries.some(item => item.path === entry.path) || undefined,
        'data-changed': mark?.status, 'data-ignored': ignored.has(entry.path) || undefined,
        draggable: !busy,
        onDragStart: (event: React.DragEvent<HTMLButtonElement>) => {
          drag.current = entry;
          event.dataTransfer.setData('text/plain', entry.path);
          event.dataTransfer.effectAllowed = 'move';
        },
        onDragEnd: () => { drag.current = undefined; },
        onDragOver: entry.isDirectory ? allowDrop : undefined,
        onDrop: entry.isDirectory ? (event: React.DragEvent<HTMLButtonElement>) => acceptDrop(event, entry.path) : undefined,
      },
    };
  };

  const result = search?.key === searchKey ? search.result : null;
  function searchHit(hit: Hit) {
    const path = hit.relativePath;
    if (!isRelative(path)) return null;
    const expandedHere = !closedHits.includes(path);
    const matchMenu = (event: MouseEvent<HTMLButtonElement>, match?: Match) => {
      const anchor = event.currentTarget;
      const entry = { path, name: basename(path), isDirectory: false };
      const items = contextItems(entry, [entry], anchor);
      items.unshift({ label: 'Reveal in Explorer', action: () => showTreeFile(path) });
      if (match) items.unshift({ label: 'Copy Line Path', action: () => copyText(path + ':' + match.line + ':' + match.column) });
      openMenu(event, entry.name, items);
    };
    return <div key={path}>
      <button type="button" className="fm-world-row fm-explorer-hit-file" aria-expanded={expandedHere}
        onClick={() => setClosedHits((prev) => expandedHere ? [...prev, path] : prev.filter((value) => value !== path))}
        {...FINGER_HOLD} onContextMenu={matchMenu}>
        <CaretRight aria-hidden />{explorerGlyph(path, false)}<span>{basename(path)}{dirname(path) && <small>{dirname(path)}</small>}</span>
        <small>{hit.matches.length}</small>
      </button>
      {expandedHere && hit.matches.map((match, index) => {
        const line = match.lineContent;
        const start = Math.max(0, match.column - 1);
        return <button type="button" className="fm-world-row fm-explorer-match" key={index}
          onClick={() => open(path, { line: match.line, column: match.column, mode: 'source' })}
          {...FINGER_HOLD} onContextMenu={(event) => matchMenu(event, match)}>
          <small>{match.line}</small><span>{line.slice(0, start)}<mark>{line.slice(start, start + match.matchLength)}</mark>{line.slice(start + match.matchLength)}</span>
        </button>;
      })}
    </div>;
  }

  return <div className="fm-explorer" ref={panel}>
    <TreeHeader title={title} tools={header.tools} disabled={id => id === 'collapse' && !expanded.length}
      run={(id, event) => {
        if (id === 'collapse') setExpanded([]);
        else if (id === 'refresh') refresh();
        else if (id === 'more') openMenu(event, 'Explorer actions', rootItems(event.currentTarget));
      }} />
    {trashOpen ? <section aria-label="Workspace Trash" className="fm-explorer-list fm-explorer-trash">
      <div className="fm-explorer-trash-head">
        <h3>Trash</h3>
        <button type="button" className="fm-overlay-control" onClick={() => { setTrashOpen(false); setNote(''); }}>Back to files</button>
      </div>
      {note && <p className="fm-explorer-note" role="status">{note}</p>}
      {trash?.map((entry) => <div key={entry.id} className="fm-explorer-trash-item">
        {explorerGlyph(entry.path, entry.isDirectory)}
        <span><strong>{entry.name}</strong>{dirname(entry.path) && <small>{dirname(entry.path)}</small>}</span>
        <button type="button" className="fm-overlay-control" title={`Restore ${entry.name}`} disabled={busy}
          onClick={() => restore(entry)}>Restore</button>
      </div>)}
      {!trash?.length && <p className="fm-explorer-empty" role="status">{trash === null ? 'Could not load Trash.'
        : trash ? 'Trash is empty.' : 'Loading Trash…'}</p>}
    </section> : <>
    {sparse.length ? <TreePicker label={header.root.label} value={sparse.includes(root) ? root : ''} onChange={rootAt}
      choices={[{ value: '', label: header.root.all }, ...sparse.map(path => ({ value: path, label: path }))]} /> : null}
    {root && <button className="fm-explorer-root" type="button" title={header.root.reset} onClick={() => rootAt('')}>{root} <TreeGlyph icon="clear" /></button>}
    <TreeQuery modes={header.queries} mode={header.queries.find(item => item.id === mode)!} modesLabel={header.queryLabel}
      onMode={value => setMode(value === 'contents' ? 'contents' : 'names')} input={input} value={mode === 'names' ? names : contents}
      onChange={mode === 'names' ? setNames : setContents}
      onEnter={() => { if (mode === 'names' && ordered[0] && !ordered[0].isDirectory) open(ordered[0].path); }}>
      {mode === 'contents' && <div className="fm-explorer-options">
        {([['caseSensitive', 'Match Case', 'Aa'], ['wholeWord', 'Match Whole Word', 'Ab'], ['useRegex', 'Use Regular Expression', '.*']] as const)
          .map(([key, label, icon]) => <button type="button" key={key} title={label} aria-label={label} aria-pressed={filters[key]}
            onClick={() => setFilters({ ...filters, [key]: !filters[key] })}>{icon}</button>)}
        <button type="button" title="Search filters" aria-label="Search filters" aria-expanded={showGlobs}
          onClick={() => setShowGlobs(!showGlobs)}><DotsThree aria-hidden /></button>
      </div>}
      {mode === 'contents' && showGlobs && <div className="fm-explorer-globs">
        <label>Files to include<input value={filters.includePattern} placeholder="e.g. *.ts, src/**" onChange={(event) => setFilters({ ...filters, includePattern: event.target.value })} /></label>
        <label>Files to exclude<input value={filters.excludePattern} placeholder="e.g. *.min.js, dist/**" onChange={(event) => setFilters({ ...filters, excludePattern: event.target.value })} /></label>
      </div>}
    </TreeQuery>
    {note && <p className="fm-explorer-note" role="status">{note} <Tool label="Dismiss" onClick={() => setNote('')}><X aria-hidden /></Tool></p>}
    {edit && <form className="fm-explorer-edit" data-surface-human-only="" onSubmit={(event) => { event.preventDefault(); void saveEdit(); }}>
      <label>{newName[edit.kind]}<input autoFocus value={edit.value} maxLength={255}
        onChange={(event) => setEdit({ ...edit, value: event.target.value })}
        onKeyDown={(event) => { if (event.key === 'Escape') setEdit(null); }} /></label>
      <button type="submit" className="fm-overlay-control" disabled={busy || !edit.value.trim()}>{newName[edit.kind]}</button>
      <CloseButton small onClose={() => setEdit(null)} />
    </form>}
    <div className="fm-explorer-list" aria-label={mode === 'names' ? 'Workspace files' : 'Search results'}
      onDragOver={mode === 'names' ? allowDrop : undefined} onDrop={mode === 'names' ? (event) => acceptDrop(event, root) : undefined}
      onContextMenu={(event) => { if (mode === 'names') openMenu(event, 'Explorer actions', rootItems(event.currentTarget)); }}>
      {mode === 'names' ? <>
        <TreeNodes legacy rows={rows} present={row} states={states} toggle={expand}
          choose={({ node }, event) => choose(node, event)} 
          onMenu={({ node }, event) => entryMenu(event, node)} />
        {!ordered.length && <TreeNotice status>{filter ? states.noMatches : directories.get(root) === null
          ? states.unavailable : directories.get(root) ? states.empty : states.loading}</TreeNotice>}
      </> : <>
        <p className="fm-explorer-empty" role="status">{!query ? 'Type to search in files' : result === null ? 'Searching…'
          : !result ? 'Could not search this workspace.' : !result.totalMatches ? 'No results'
          : result.totalMatches + (result.totalMatches === 1 ? ' result' : ' results') + ' in ' + result.files.length +
            (result.files.length === 1 ? ' file' : ' files') + (result.truncated ? ' · Results truncated' : '')}</p>
        {result?.files.filter((hit) => !isTrashPath(hit.relativePath)).map(searchHit)}
      </>}
    </div>
    </>}
    {menu && <TreeMenu menu={menu} close={() => setMenu(null)} />}
    {confirm && <DeleteConfirm request={confirm} close={() => setConfirm(null)} remove={() => void remove()} />}
  </div>;
}
