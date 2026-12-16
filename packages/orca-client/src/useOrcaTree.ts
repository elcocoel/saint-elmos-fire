// Fire's tree comes from the shared engine projection (/api/companion-projection); an engine without it keeps the
// HTTP read, every 3 s while the tab is visible and once more when it comes back.
// The rows' order settles the way Orca's sidebar does (tree-settle.ts): a reshuffle waits
// until 3 s after the last one, so rows don't jump under the pointer; adds and removes show at once.
'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { fetchTree, HomeGone, type OrcaTree } from './orca-tree';
import { fallBackHome, ORCA_HOME, pickedHome, usePickedHome } from './homes';
import { projectedCrew, useCompanionProjection } from './companion-projection';
import { applyTreeOrders, INITIAL_TREE_SETTLE, reduceTreeSettle, treeOrders, type TreeSettleState } from './tree-settle';

export const TREE_POLL_MS = 3_000;

export function useVisiblePoll(run: () => Promise<void>, everyMs: number, key: unknown, enabled = true) {
  const runRef = useRef(run);
  runRef.current = run;
  useEffect(() => {
    if (!enabled) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const tick = async () => {
      if (stopped) return;
      if (document.visibilityState === 'visible') await runRef.current().catch(() => {});
      if (!stopped) timer = setTimeout(tick, everyMs);
    };
    const onVisible = () => {
      if (document.visibilityState !== 'visible') return;
      if (timer) clearTimeout(timer);
      void tick();
    };
    void tick();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [everyMs, key, enabled]);
}

function useSettledTree(raw: OrcaTree | null): OrcaTree | null {
  const [settle, setSettle] = useState<TreeSettleState>(INITIAL_TREE_SETTLE);
  useEffect(() => {
    if (raw) setSettle((was) => reduceTreeSettle(was, { kind: 'tree', orders: treeOrders(raw) }, Date.now()));
  }, [raw]);
  useEffect(() => {
    if (settle.deadline === null) return;
    const id = setTimeout(() => setSettle((was) => reduceTreeSettle(was, { kind: 'deadline' }, Date.now())),
      Math.max(0, settle.deadline - Date.now()));
    return () => clearTimeout(id);
  }, [settle.deadline]);
  return useMemo(() => raw ? applyTreeOrders(raw, settle.settled) : null, [raw, settle.settled]);
}

/** The picked home's tree. `home` says whose tree it is: while a newly picked home's first tree is on its way, the
 *  previous one is still shown, and a door must not prune the new home's panes against it (per-app memory). */
function useLegacyOrcaTree(enabled: boolean): {
  tree: OrcaTree | null; error: string | null; refresh: () => Promise<void>; home: string | null; live: boolean;
} {
  const [latest, setLatest] = useState<OrcaTree | null>(null);
  const [latestHome, setLatestHome] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [liveHome, setLiveHome] = useState<string | null>(null);
  const request = useRef(0);
  // The home picked in the rail; Orca unless another connected home is picked.
  const home = usePickedHome();
  const refresh = useCallback(async () => {
    const sequence = ++request.current;
    const isCurrent = () => sequence === request.current && home === pickedHome();
    try {
      const next = await fetchTree(fetch, home === ORCA_HOME ? undefined : home);
      if (!isCurrent()) return;
      setLatest(next);
      setLatestHome(home);
      setLiveHome(next.live ? home : null);
      setError(null);
    } catch (err) {
      if (!isCurrent()) return;
      if (err instanceof HomeGone) {
        // Reconnecting or closed, the app keeps its place, its pick and its last tree. Switched off or not on this
        // machine, it has left the rail: no tree, and the pick moves to a connected app.
        setLiveHome(err.live ? home : null);
        if (err.state === 'off' || err.state === 'absent') {
          setLatest(null);
          setLatestHome(null);
          fallBackHome(home);
        }
      }
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [home]);
  useVisiblePoll(refresh, TREE_POLL_MS, home, enabled);
  const tree = useSettledTree(latest);
  return { tree, error, refresh, home: latestHome, live: liveHome === home };
}

export function useOrcaTree() {
  const projection = useCompanionProjection();
  const fallback = useLegacyOrcaTree(projection.legacy);
  const home = usePickedHome();
  const raw = projection.value?.trees[home] ?? null;
  const error = projection.value?.errors[home];
  const tree = useSettledTree(raw);
  const crew = useMemo(() => projectedCrew(projection.value), [projection.value?.crew, projection.value?.liveCrew]);
  return {
    ...(projection.legacy ? fallback : {
      tree, home: tree ? home : null, error: error?.message ?? null, refresh: projection.refresh,
      live: home === ORCA_HOME && projection.value?.orcaLive === true && error?.state !== 'off' && error?.state !== 'absent',
    }),
    legacy: projection.legacy,
    crew,
  };
}
