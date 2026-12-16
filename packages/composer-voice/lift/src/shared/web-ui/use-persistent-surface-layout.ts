'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import {
  moveSurfaceRect,
  resizeSurfaceRect,
  restoreSurfaceLayout,
  serializeSurfaceLayout,
  type ResizeEdge,
  type SurfaceBounds,
  type SurfaceConstraintMap,
  type SurfaceGrid,
  type SurfaceLayout,
  type SurfacePoint,
  type SurfaceRect,
} from "./surface-layout-model";

export type LayoutPersistenceState = "loading" | "saving" | "saved" | "error";

export interface PersistentSurfaceLayoutOptions {
  scope: string;
  defaults: SurfaceLayout;
  constraints: SurfaceConstraintMap;
  bounds: SurfaceBounds;
  grid?: SurfaceGrid;
  collisionGap?: number;
  /** When present, this canonical account writer replaces localStorage. */
  externalPersistence?: {
    authorityKey: string;
    onChange: (layout: SurfaceLayout) => Promise<void>;
    onReset?: () => Promise<void>;
  };
}

export interface PersistentSurfaceLayout {
  layout: SurfaceLayout;
  moveSurface: (id: string, delta: SurfacePoint) => void;
  resizeSurface: (id: string, edge: ResizeEdge, delta: SurfacePoint) => void;
  setSurfaceRect: (id: string, rect: SurfaceRect) => void;
  resetLayout: () => void;
  persistenceState: LayoutPersistenceState;
}

const STORAGE_PREFIX = "saint-elmo:surface-layout:v2:";
const WRITE_DEBOUNCE_MS = 140;

export interface SurfaceLayoutWriteScheduler {
  set: (callback: () => void, delay: number) => number;
  clear: (token: number) => void;
}

export function scheduleSurfaceLayoutWrite(
  serialized: string,
  write: (value: string) => void,
  scheduler: SurfaceLayoutWriteScheduler,
  delay: number,
): () => void {
  let pending = true;
  const flush = () => {
    if (!pending) return;
    pending = false;
    write(serialized);
  };
  const timer = scheduler.set(flush, delay);
  return () => {
    scheduler.clear(timer);
    flush();
  };
}

export function surfaceLayoutStorageKey(scope: string): string {
  return `${STORAGE_PREFIX}${scope}`;
}

export function usePersistentSurfaceLayout({
  scope,
  defaults,
  constraints,
  bounds,
  grid,
  collisionGap = 0,
  externalPersistence,
}: PersistentSurfaceLayoutOptions): PersistentSurfaceLayout {
  const storageKey = useMemo(() => surfaceLayoutStorageKey(scope), [scope]);
  const [layout, setLayout] = useState<SurfaceLayout>(() =>
    restoreSurfaceLayout(null, defaults, bounds, constraints, grid, collisionGap),
  );
  const [persistenceState, setPersistenceState] =
    useState<LayoutPersistenceState>("loading");
  const [hydratedStorageKey, setHydratedStorageKey] = useState<string | null>(null);
  const ready = hydratedStorageKey === storageKey;
  const latestLayout = useRef(layout);
  latestLayout.current = layout;
  const externalWrite = useRef(externalPersistence?.onChange);
  externalWrite.current = externalPersistence?.onChange;
  const externalReset = useRef(externalPersistence?.onReset);
  externalReset.current = externalPersistence?.onReset;
  const externalMode = externalPersistence != null;
  const externalAuthorityKey = externalPersistence?.authorityKey;
  const externalAuthorityKeyRef = useRef(externalAuthorityKey);
  externalAuthorityKeyRef.current = externalAuthorityKey;
  const dirtyVersion = useRef(0);
  const dirtyWriter = useRef<((layout: SurfaceLayout) => Promise<void>) | undefined>();
  const dirtyAuthorityKey = useRef<string | undefined>();

  useEffect(() => {
    dirtyVersion.current = 0;
    dirtyWriter.current = undefined;
    dirtyAuthorityKey.current = undefined;
    if (externalMode) {
      setLayout(
        restoreSurfaceLayout(null, defaults, bounds, constraints, grid, collisionGap),
      );
      setPersistenceState("saved");
      setHydratedStorageKey(storageKey);
      return;
    }
    try {
      setLayout(
        restoreSurfaceLayout(
          window.localStorage.getItem(storageKey),
          defaults,
          bounds,
          constraints,
          grid,
          collisionGap,
        ),
      );
      setPersistenceState("saved");
    } catch {
      setLayout(
        restoreSurfaceLayout(null, defaults, bounds, constraints, grid, collisionGap),
      );
      setPersistenceState("error");
    }
    setHydratedStorageKey(storageKey);
  }, [externalAuthorityKey, externalMode, storageKey]);

  useEffect(() => {
    if (!ready) return;
    if (externalMode) {
      if (dirtyVersion.current !== 0) return;
      setLayout(
        restoreSurfaceLayout(null, defaults, bounds, constraints, grid, collisionGap),
      );
      return;
    }
    setLayout((current) =>
      restoreSurfaceLayout(
        serializeSurfaceLayout(current),
        defaults,
        bounds,
        constraints,
        grid,
        collisionGap,
      ),
    );
  }, [bounds, collisionGap, constraints, defaults, externalMode, grid, ready]);

  useEffect(() => {
    if (!ready) return;
    if (externalMode) {
      const version = dirtyVersion.current;
      const authorityKey = dirtyAuthorityKey.current;
      const write = dirtyWriter.current;
      if (version === 0) {
        setPersistenceState("saved");
        return;
      }
      setPersistenceState("saving");
      const timer = window.setTimeout(() => {
        if (
          !write
          || authorityKey !== externalAuthorityKeyRef.current
          || authorityKey !== dirtyAuthorityKey.current
        ) return;
        void write(layout).then(
          () => {
            if (
              authorityKey !== externalAuthorityKeyRef.current
              || dirtyVersion.current !== version
            ) return;
            dirtyVersion.current = 0;
            dirtyWriter.current = undefined;
            dirtyAuthorityKey.current = undefined;
            setPersistenceState("saved");
          },
          () => {
            if (
              authorityKey === externalAuthorityKeyRef.current
              && dirtyVersion.current === version
            ) setPersistenceState("error");
          },
        );
      }, WRITE_DEBOUNCE_MS);
      return () => window.clearTimeout(timer);
    }
    setPersistenceState("saving");
    return scheduleSurfaceLayoutWrite(
      serializeSurfaceLayout(layout),
      (serialized) => {
        try {
          window.localStorage.setItem(storageKey, serialized);
          setPersistenceState("saved");
        } catch {
          setPersistenceState("error");
        }
      },
      {
        set: (callback, delay) => window.setTimeout(callback, delay),
        clear: (token) => window.clearTimeout(token),
      },
      WRITE_DEBOUNCE_MS,
    );
  }, [externalAuthorityKey, externalMode, layout, ready, storageKey]);

  useEffect(() => {
    if (externalMode) return;
    const onStorage = (event: StorageEvent) => {
      if (event.key !== storageKey) return;
      setLayout(restoreSurfaceLayout(
        event.newValue,
        defaults,
        bounds,
        constraints,
        grid,
        collisionGap,
      ));
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [bounds, collisionGap, constraints, defaults, externalMode, grid, storageKey]);

  useEffect(() => {
    if (!ready || externalMode) return;
    return () => {
      try {
        window.localStorage.setItem(
          storageKey,
          serializeSurfaceLayout(latestLayout.current),
        );
      } catch {
        // The mounted state already surfaces storage failures. Unmount has no
        // remaining UI to update, but still makes the best honest flush attempt.
      }
    };
  }, [externalMode, ready, storageKey]);

  useEffect(() => () => {
    const write = dirtyWriter.current;
    if (!write || dirtyVersion.current === 0) return;
    void write(latestLayout.current).catch(() => undefined);
  }, []);

  const moveSurface = useCallback(
    (id: string, delta: SurfacePoint) => {
      if (externalMode) {
        dirtyVersion.current += 1;
        dirtyWriter.current = externalWrite.current;
        dirtyAuthorityKey.current = externalAuthorityKey;
      }
      setLayout((current) => {
        const rect = current[id];
        const rule = constraints[id];
        if (!rect || !rule) return current;
        const obstacles = Object.entries(current)
          .filter(([surfaceId]) => surfaceId !== id)
          .map(([, other]) => other);
        return {
          ...current,
          [id]: moveSurfaceRect(
            rect,
            delta,
            bounds,
            rule,
            grid,
            obstacles,
            collisionGap,
          ),
        };
      });
    },
    [bounds, collisionGap, constraints, externalAuthorityKey, externalMode, grid],
  );

  const resizeSurface = useCallback(
    (id: string, edge: ResizeEdge, delta: SurfacePoint) => {
      if (externalMode) {
        dirtyVersion.current += 1;
        dirtyWriter.current = externalWrite.current;
        dirtyAuthorityKey.current = externalAuthorityKey;
      }
      setLayout((current) => {
        const rect = current[id];
        const rule = constraints[id];
        if (!rect || !rule) return current;
        const obstacles = Object.entries(current)
          .filter(([surfaceId]) => surfaceId !== id)
          .map(([, other]) => other);
        return {
          ...current,
          [id]: resizeSurfaceRect(
            rect,
            edge,
            delta,
            bounds,
            rule,
            grid,
            obstacles,
            collisionGap,
          ),
        };
      });
    },
    [bounds, collisionGap, constraints, externalAuthorityKey, externalMode, grid],
  );

  const setSurfaceRect = useCallback(
    (id: string, rect: SurfaceRect) => {
      if (externalMode) {
        dirtyVersion.current += 1;
        dirtyWriter.current = externalWrite.current;
        dirtyAuthorityKey.current = externalAuthorityKey;
      }
      setLayout((current) => {
        if (!constraints[id]) return current;
        return restoreSurfaceLayout(
          serializeSurfaceLayout({ ...current, [id]: rect }),
          defaults,
          bounds,
          constraints,
          grid,
          collisionGap,
        );
      });
    },
    [bounds, collisionGap, constraints, defaults, externalAuthorityKey, externalMode, grid],
  );

  const resetLayout = useCallback(() => {
    setLayout(
      restoreSurfaceLayout(null, defaults, bounds, constraints, grid, collisionGap),
    );
    const reset = externalReset.current;
    const authorityKey = externalAuthorityKey;
    if (!externalMode || !reset) return;
    dirtyVersion.current = 0;
    dirtyWriter.current = undefined;
    dirtyAuthorityKey.current = undefined;
    setPersistenceState("saving");
    void reset().then(
      () => {
        if (authorityKey === externalAuthorityKeyRef.current) setPersistenceState("saved");
      },
      () => {
        if (authorityKey === externalAuthorityKeyRef.current) setPersistenceState("error");
      },
    );
  }, [bounds, collisionGap, constraints, defaults, externalAuthorityKey, externalMode, grid]);

  return {
    layout,
    moveSurface,
    resizeSurface,
    setSurfaceRect,
    resetLayout,
    persistenceState,
  };
}
