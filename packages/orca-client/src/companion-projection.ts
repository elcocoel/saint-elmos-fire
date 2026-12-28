'use client';

import { answered } from './request-error.ts';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { chatOptionStore, type LiveOptionFields } from './chat-option-store';
import type { ChatSettingsOptions } from './chat-settings';
import { mergeLiveCrew, type Crew, type LiveCrews } from './crew';
import { allChats, allHelperChats, allHiddenChats, type OrcaTree, type TreeWorkspace } from './orca-tree';
import type { UsageView } from './usage-api';
import { onTreeScope, scopedTrees, treeScope } from './tree-scope';

const PATH = '/api/companion-projection';
type HomeError = { message: string; state?: string };

export type ProjectionSnapshot = Readonly<{
  type: 'snapshot';
  revision: number;
  trees: Readonly<Record<string, OrcaTree>>;
  errors: Readonly<Record<string, HomeError>>;
  crew: Crew;
  liveCrew: LiveCrews;
  orcaLive: boolean;
  options?: Readonly<Record<string, ChatSettingsOptions>>;
  optionFields?: Readonly<Record<string, LiveOptionFields>>;
  catalogRevision?: number;
  usage?: Readonly<{ view: UsageView | null; error: string | null }>;
}>;
type ProjectionDelta = Readonly<{
  type: 'delta';
  revision: number;
  from: number;
  trees?: Readonly<Record<string, OrcaTree | null>>;
  errors?: Readonly<Record<string, HomeError | null>>;
  crew?: Readonly<Record<string, Crew[string] | null>>;
  liveCrew?: Readonly<Record<string, LiveCrews[string] | null>>;
  orcaLive?: boolean;
  options?: Readonly<Record<string, ChatSettingsOptions | null>>;
  optionFields?: Readonly<Record<string, LiveOptionFields | null>>;
  catalogRevision?: number;
  usage?: ProjectionSnapshot['usage'];
}>;

function merge<T>(before: Readonly<Record<string, T>>, change?: Readonly<Record<string, T | null>>): Readonly<Record<string, T>> {
  if (!change || Object.keys(change).length === 0) return before;
  const copy = { ...before };
  for (const [key, value] of Object.entries(change)) {
    if (value === null) delete copy[key];
    else copy[key] = value;
  }
  return copy;
}

export function applyProjectionDelta(before: ProjectionSnapshot, frame: ProjectionDelta): ProjectionSnapshot | null {
  if (frame.revision <= before.revision) return before;
  if (frame.from !== before.revision || frame.revision !== frame.from + 1) return null;
  return {
    ...before, revision: frame.revision, trees: merge(before.trees, frame.trees), crew: merge(before.crew, frame.crew),
    liveCrew: merge(before.liveCrew, frame.liveCrew),
    errors: merge(before.errors, frame.errors), orcaLive: frame.orcaLive ?? before.orcaLive,
    options: frame.options ? merge(before.options ?? {}, frame.options) : before.options,
    optionFields: frame.optionFields ? merge(before.optionFields ?? {}, frame.optionFields) : before.optionFields,
    catalogRevision: frame.catalogRevision ?? before.catalogRevision,
    usage: frame.usage ?? before.usage,
  };
}

let published: ProjectionSnapshot | null = null;
const projectionListeners = new Set<() => void>();
const listenProjection = (listener: () => void) => {
  projectionListeners.add(listener);
  return () => { projectionListeners.delete(listener); };
};

/** A door's scope (tree-scope.ts) over a snapshot: its trees, that folder's alone. The same object while neither changes,
 *  and the engine's own with no scope (Fire's window). */
const scopedSnapshots = new WeakMap<ProjectionSnapshot, ProjectionSnapshot>();
export function scopedSnapshot(snapshot: ProjectionSnapshot): ProjectionSnapshot;
export function scopedSnapshot(snapshot: ProjectionSnapshot | null): ProjectionSnapshot | null;
export function scopedSnapshot(snapshot: ProjectionSnapshot | null): ProjectionSnapshot | null {
  if (!snapshot || !treeScope()) return snapshot;
  const trees = scopedTrees(snapshot.trees);
  if (trees === snapshot.trees) return snapshot;
  const kept = scopedSnapshots.get(snapshot);
  if (kept?.trees === trees) return kept;
  const scoped = { ...snapshot, trees };
  scopedSnapshots.set(snapshot, scoped);
  return scoped;
}
// A scope set or changed draws the trees again.
onTreeScope(() => { for (const listener of projectionListeners) listener(); });

export function useCompanionValue<T>(select: (projection: ProjectionSnapshot | null) => T): T {
  return useSyncExternalStore(listenProjection, () => select(scopedSnapshot(published)), () => select(null));
}

const placements = new WeakMap<OrcaTree, Map<string, TreeWorkspace>>();

export function useProjectedWorkspace(sessionId: string | null | undefined) {
  return useCompanionValue((snapshot) => {
    if (!snapshot || !sessionId) return undefined;
    for (const tree of Object.values(snapshot.trees)) {
      let known = placements.get(tree);
      if (!known) {
        known = new Map([...allChats(tree), ...allHiddenChats(tree), ...allHelperChats(tree)].map(chat => [chat.sessionId, chat.workspace]));
        placements.set(tree, known);
      }
      const workspace = known.get(sessionId);
      if (workspace) return workspace;
    }
    return undefined;
  });
}

function publish(next: ProjectionSnapshot) {
  const store = chatOptionStore();
  if (published?.catalogRevision !== undefined && next.catalogRevision !== published.catalogRevision) {
    store.invalidateNative();
  }
  const options = next.options ?? {};
  for (const [id, option] of Object.entries(options)) {
    if (published?.options?.[id] !== option) store.apply(id, option);
  }
  for (const id of Object.keys(published?.options ?? {})) {
    if (!(id in options)) store.invalidate(id);
  }
  for (const [id, fields] of Object.entries(next.optionFields ?? {})) {
    if (published?.optionFields?.[id] !== fields) store.patchExisting(id, fields);
  }
  published = next;
  for (const listener of projectionListeners) listener();
}

export function projectedCrew(value: ProjectionSnapshot | null): Crew | null {
  return value ? mergeLiveCrew(value.crew, value.liveCrew) : null;
}

async function snapshot(refresh: boolean, signal?: AbortSignal): Promise<ProjectionSnapshot | null> {
  const response = await fetch(refresh ? `${PATH}?refresh=true` : PATH, { signal });
  if (response.status === 404 || !response.headers.get('content-type')?.includes('application/json')) return null;
  if (!response.ok) throw new Error(answered(response.status));
  const value = await response.json() as ProjectionSnapshot;
  return value.type === 'snapshot' ? value : null;
}

export function useCompanionProjection() {
  const [value, setValue] = useState<ProjectionSnapshot | null>(null);
  const scope = useSyncExternalStore(onTreeScope, treeScope, () => null);
  const [legacy, setLegacy] = useState(false);
  const current = useRef<ProjectionSnapshot | null>(null);
  const update = useCallback((next: ProjectionSnapshot) => {
    current.current = next;
    publish(next);
    setValue(next);
  }, []);

  useEffect(() => {
    const lifecycle = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let source: WebSocket | undefined;
    let failures = 0;
    const retry = (connect: () => void) => {
      if (!lifecycle.signal.aborted) timer = setTimeout(connect, Math.min(30_000, 500 * 2 ** Math.min(failures++, 6)));
    };
    const connect = () => {
      const url = new URL(PATH, window.location.href);
      url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
      source = new WebSocket(url);
      source.onmessage = ({ data }) => {
        try {
          const frame = JSON.parse(String(data)) as ProjectionSnapshot | ProjectionDelta;
          const next = frame.type === 'snapshot' ? frame : current.current && applyProjectionDelta(current.current, frame);
          if (next) {
            failures = 0;
            if (next !== current.current) update(next);
          } else source?.close();
        } catch {
          source?.close();
        }
      };
      source.onclose = () => retry(connect);
    };
    const bootstrap = () => {
      void snapshot(false, lifecycle.signal).then((next) => {
        if (lifecycle.signal.aborted) return;
        if (next === null) setLegacy(true);
        else {
          update(next);
          connect();
        }
      }, () => retry(bootstrap));
    };
    bootstrap();
    return () => {
      lifecycle.abort();
      if (timer) clearTimeout(timer);
      source?.close();
    };
  }, [update]);

  const refresh = useCallback(async () => {
    const next = await snapshot(true);
    if (next && next.revision >= (current.current?.revision ?? 0)) update(next);
  }, [update]);
  const shown = useMemo(() => scopedSnapshot(value), [value, scope]);
  return { value: shown, legacy, refresh };
}
