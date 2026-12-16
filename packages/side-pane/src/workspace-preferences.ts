import { useMemo, useSyncExternalStore } from 'react';
import type { SidebarPreferences, TreeWorkspace } from '@elmo/orca-client/orca-tree';

export type Visibility = 'show' | 'hide';
export type WorktreeSource = { id: string; rootPath: string };
export type WorktreeVisibility = {
  external: Visibility;
  customSources: WorktreeSource[];
  sourcePreferences: { builtIn: Partial<Record<'claude' | 'gsd', Visibility>>; custom: Record<string, Visibility> };
};
export type WorkspaceDefaults = {
  nestWorkspaces: boolean;
  allowArtifactPublishing: boolean;
  worktreeVisibilityDefaults: WorktreeVisibility;
  revision: string;
};
export const WORKSPACE_DEFAULTS = '/api/settings/workspaces';
export const SIDEBAR_STORAGE = 'fire.sidebar.preferences';

export async function readWorkspaceDefaults(): Promise<WorkspaceDefaults> {
  const response = await fetch(WORKSPACE_DEFAULTS);
  if (!response.ok) throw new Error('Could not read workspace settings.');
  return await response.json() as WorkspaceDefaults;
}

const defaultsReaders = new Set<(values: WorkspaceDefaults) => void>();

/** Read when a view opens; a save in this window hands the saved values to every open reader. */
export function watchWorkspaceDefaults(apply: (values: WorkspaceDefaults) => void): { stop: () => void } {
  let stopped = false;
  const reader = (values: WorkspaceDefaults) => { if (!stopped) apply(values); };
  defaultsReaders.add(reader);
  readWorkspaceDefaults().then(reader, () => { /* the view stays as it was */ });
  return { stop: () => { stopped = true; defaultsReaders.delete(reader); } };
}

export function workspaceDefaultsSaved(values: WorkspaceDefaults) {
  for (const reader of defaultsReaders) reader(values);
}

const OTHER_DEVICES_STORAGE = 'fire.sidebar.hide-other-devices';
const localListeners = new Set<() => void>();
const memory = new Map<string, string>();
function readLocal(key: string) {
  if (memory.has(key)) return memory.get(key) ?? '';
  try { return localStorage.getItem(key) ?? ''; } catch { return ''; }
}
function writeLocal(key: string, raw: string) {
  let saved = true;
  try { localStorage.setItem(key, raw); memory.delete(key); } catch { memory.set(key, raw); saved = false; }
  for (const listener of localListeners) listener();
  return saved;
}
function subscribeLocal(listener: () => void) {
  localListeners.add(listener);
  const changed = (event: StorageEvent) => { if (event.key === SIDEBAR_STORAGE || event.key === OTHER_DEVICES_STORAGE || event.key === null) listener(); };
  const browserWindow = typeof window === 'undefined' ? null : window;
  browserWindow?.addEventListener?.('storage', changed);
  return () => { localListeners.delete(listener); browserWindow?.removeEventListener?.('storage', changed); };
}
const readSidebar = () => readLocal(SIDEBAR_STORAGE);
const readOtherDevices = () => readLocal(OTHER_DEVICES_STORAGE) === 'true';
function parseSidebar(raw: string): Record<string, SidebarPreferences> {
  try {
    const value = JSON.parse(raw);
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  } catch { return {}; }
}
export function readSidebarPreferences() { return parseSidebar(readSidebar()); }
export function useSidebarPreferences() {
  const raw = useSyncExternalStore(subscribeLocal, readSidebar, () => '');
  return useMemo(() => parseSidebar(raw), [raw]);
}
export const saveSidebarPreferences = (values: Record<string, SidebarPreferences>) => writeLocal(SIDEBAR_STORAGE, JSON.stringify(values));
export const useHideOtherDeviceWorkspaces = () => useSyncExternalStore(subscribeLocal, readOtherDevices, () => false);
export const saveHideOtherDeviceWorkspaces = (value: boolean) => writeLocal(OTHER_DEVICES_STORAGE, String(value));

let visibility: WorktreeVisibility | undefined;
let stopVisibility: (() => void) | undefined;
const visibilityListeners = new Set<() => void>();
function subscribeVisibility(listener: () => void) {
  visibilityListeners.add(listener);
  stopVisibility ??= watchWorkspaceDefaults(values => {
    visibility = values.worktreeVisibilityDefaults;
    for (const changed of visibilityListeners) changed();
  }).stop;
  return () => {
    visibilityListeners.delete(listener);
    if (!visibilityListeners.size) { stopVisibility?.(); stopVisibility = undefined; }
  };
}
const noVisibility = () => () => {};
export function useWorkspaceVisibility(enabled = true) {
  return useSyncExternalStore(enabled ? subscribeVisibility : noVisibility, () => enabled ? visibility : undefined, () => undefined);
}

type AbsoluteWorktreePath = { root: string; parts: string[] };

function absoluteWorktreePath(path: string): AbsoluteWorktreePath | undefined {
  const drive = /^([a-z]):[\\/]/i.exec(path);
  if (drive) return { root: 'drive:' + drive[1].toLowerCase(), parts: path.slice(3).toLowerCase().split(/[\\/]+/).filter(Boolean) };

  // A UNC authority and share are the volume. POSIX only treats / as a separator.
  if (path.startsWith('\\\\') || /^\/\/[^/]/.test(path)) {
    const [server, share, ...parts] = path.slice(2).toLowerCase().split(/[\\/]+/);
    if (server && share) return { root: `unc:${server}/${share}`, parts: parts.filter(Boolean) };
  }
  if (path.startsWith('/')) return { root: 'posix:/', parts: path.split('/').filter(Boolean) };
}

function isDescendant(candidate: AbsoluteWorktreePath, source: AbsoluteWorktreePath): boolean {
  return source.root === candidate.root && source.parts.length < candidate.parts.length
    && source.parts.every((part, index) => part === candidate.parts[index]);
}

export function externalWorktreeVisible(row: TreeWorkspace, settings: WorktreeVisibility): boolean {
  if (!row.hiddenInOrca && !row.unregistered) return true;
  const path = row.path ?? row.id.split('::').at(-1) ?? '';
  const candidate = absoluteWorktreePath(path);
  if (!candidate) return settings.external === 'show';

  let custom: { id: string; depth: number } | undefined;
  for (const { id, rootPath } of settings.customSources) {
    const source = absoluteWorktreePath(rootPath);
    if (source && source.parts.length > (custom?.depth ?? -1) && isDescendant(candidate, source)) {
      custom = { id, depth: source.parts.length };
    }
  }
  if (custom) return (settings.sourcePreferences.custom[custom.id] ?? settings.external) === 'show';
  const { parts } = candidate;
  const builtIn = parts.slice(0, -1).includes('.gsd-workspaces') ? 'gsd'
    : parts.some((part, i) => part === '.claude' && parts[i + 1] === 'worktrees' && i + 2 < parts.length) ? 'claude' : undefined;
  return (builtIn ? settings.sourcePreferences.builtIn[builtIn] ?? settings.external : settings.external) === 'show';
}
