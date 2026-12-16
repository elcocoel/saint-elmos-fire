import { useSyncExternalStore } from 'react';

const key = 'fire.reading-preferences.v1';
export const readingDefaults = {
  gitIgnored: true,
  middleClickPaste: null as boolean | null,
  autoSave: false,
  autoSaveDelayMs: 1000,
  markdownSpellcheck: true,
  markdownReviewNotes: true,
  diffView: 'inline' as 'inline' | 'side-by-side',
  diffFileTree: false,
  diffWrap: false,
  diffWhitespace: false,
  diffCollapseUnchanged: false,
};
export type ReadingPreferences = typeof readingDefaults;
const listeners = new Set<() => void>();
let memory = '';

function read() {
  try { return localStorage.getItem(key) ?? ''; }
  catch { return memory; }
}

export function autoSaveDelay(value: number): number {
  return Number.isFinite(value) ? Math.min(10_000, Math.max(250, Math.round(value))) : readingDefaults.autoSaveDelayMs;
}

export function decodeReadingPreferences(raw: string): ReadingPreferences {
  try {
    const values = JSON.parse(raw);
    const settings = { ...readingDefaults };
    for (const field of ['gitIgnored', 'autoSave', 'markdownSpellcheck', 'markdownReviewNotes',
      'diffFileTree', 'diffWrap', 'diffWhitespace', 'diffCollapseUnchanged'] as const) {
      if (typeof values?.[field] === 'boolean') settings[field] = values[field];
    }
    if (values?.diffView === 'side-by-side') settings.diffView = 'side-by-side';
    if (typeof values?.middleClickPaste === 'boolean') settings.middleClickPaste = values.middleClickPaste;
    if (typeof values?.autoSaveDelayMs === 'number') settings.autoSaveDelayMs = autoSaveDelay(values.autoSaveDelayMs);
    return settings;
  } catch { return readingDefaults; }
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  const changed = (event: StorageEvent) => { if (event.key === key || event.key === null) listener(); };
  const browserWindow = typeof window === 'undefined' ? null : window;
  browserWindow?.addEventListener?.('storage', changed);
  return () => { listeners.delete(listener); browserWindow?.removeEventListener?.('storage', changed); };
}

export function useReadingPreferences() {
  return decodeReadingPreferences(useSyncExternalStore(subscribe, read, () => ''));
}

export function readReadingPreferences() { return decodeReadingPreferences(read()); }

export function updateReadingPreferences(update: Partial<ReadingPreferences>) {
  memory = JSON.stringify({ ...readReadingPreferences(), ...update });
  try { localStorage.setItem(key, memory); } catch { /* Private windows retain the setting in memory. */ }
  for (const listener of listeners) listener();
}
