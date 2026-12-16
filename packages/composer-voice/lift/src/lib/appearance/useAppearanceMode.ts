// Lifted from: Saint Elmo Systems
// Mode: verbatim
// Modifications: none
'use client';

import { useCallback, useEffect, useState } from 'react';
import type { SettingsManifest } from '@/settings/manifest';

export type AppearanceSnapshot = Readonly<{
  themeId: string;
  mode: string;
}>;

export type AppearanceController = AppearanceSnapshot & Readonly<{
  hydrated: boolean;
  setTheme: (themeId: string) => boolean;
  setMode: (mode: string) => boolean;
  toggle: () => void;
}>;

const appearanceListeners = new Set<() => void>();

function validTheme(manifest: SettingsManifest, candidate: string | null): string {
  return candidate && manifest.themeCatalog.some((theme) => theme.id === candidate)
    ? candidate
    : manifest.appearanceProjection.defaultThemeId;
}

function validMode(manifest: SettingsManifest, candidate: string | null): string {
  return candidate && manifest.appearanceProjection.modes.some((mode) => mode.id === candidate)
    ? candidate
    : manifest.appearanceProjection.defaultMode;
}

export function readAppearance(manifest: SettingsManifest): AppearanceSnapshot {
  if (typeof window === 'undefined') {
    return {
      themeId: manifest.appearanceProjection.defaultThemeId,
      mode: manifest.appearanceProjection.defaultMode,
    };
  }
  return {
    themeId: validTheme(
      manifest,
      window.localStorage.getItem(manifest.appearanceProjection.themeSettingsKey),
    ),
    mode: validMode(
      manifest,
      window.localStorage.getItem(manifest.appearanceProjection.modeSettingsKey),
    ),
  };
}

export function subscribeAppearance(listener: () => void): () => void {
  appearanceListeners.add(listener);
  const onStorage = () => listener();
  if (typeof window !== 'undefined') window.addEventListener('storage', onStorage);
  return () => {
    appearanceListeners.delete(listener);
    if (typeof window !== 'undefined') window.removeEventListener('storage', onStorage);
  };
}

function publishAppearance(): void {
  for (const listener of appearanceListeners) listener();
}

export function applyAppearance(
  manifest: SettingsManifest,
  update: Partial<AppearanceSnapshot>,
): AppearanceSnapshot {
  const current = readAppearance(manifest);
  const themeId = validTheme(manifest, update.themeId ?? current.themeId);
  const mode = validMode(manifest, update.mode ?? current.mode);
  if (typeof window !== 'undefined') {
    window.localStorage.setItem(manifest.appearanceProjection.themeSettingsKey, themeId);
    window.localStorage.setItem(manifest.appearanceProjection.modeSettingsKey, mode);
    document.documentElement.setAttribute('data-constellation-theme', themeId);
    document.documentElement.setAttribute('data-constellation-mode', mode);
    publishAppearance();
  }
  return { themeId, mode };
}

/** One same-tab appearance authority for app chrome, Settings, and Dev Lab. */
export function useAppearanceController(manifest: SettingsManifest): AppearanceController {
  const [snapshot, setSnapshot] = useState<AppearanceSnapshot>(() => ({
    themeId: manifest.appearanceProjection.defaultThemeId,
    mode: manifest.appearanceProjection.defaultMode,
  }));
  const [hydrated, setHydrated] = useState(false);

  useEffect(() => {
    const sync = () => {
      const next = readAppearance(manifest);
      document.documentElement.setAttribute('data-constellation-theme', next.themeId);
      document.documentElement.setAttribute('data-constellation-mode', next.mode);
      setSnapshot(next);
      setHydrated(true);
    };
    sync();
    return subscribeAppearance(sync);
  }, [manifest]);

  const setTheme = useCallback((themeId: string) => {
    if (!manifest.themeCatalog.some((theme) => theme.id === themeId)) return false;
    applyAppearance(manifest, { themeId });
    return true;
  }, [manifest]);

  const setMode = useCallback((mode: string) => {
    if (!manifest.appearanceProjection.modes.some((candidate) => candidate.id === mode)) return false;
    applyAppearance(manifest, { mode });
    return true;
  }, [manifest]);

  const toggle = useCallback(() => {
    const current = document.documentElement.getAttribute('data-constellation-mode')
      ?? readAppearance(manifest).mode;
    const next = current === 'dark' ? 'light' : 'dark';
    setMode(next);
  }, [manifest, setMode]);

  return { ...snapshot, hydrated, setTheme, setMode, toggle };
}

export function useAppearanceMode(manifest: SettingsManifest): {
  mode: string;
  toggle: () => void;
} {
  const { mode, toggle } = useAppearanceController(manifest);
  return { mode, toggle };
}
