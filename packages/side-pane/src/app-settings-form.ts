import { useEffect, useState } from 'react';
import type { SettingsDescription, SettingsGroup } from './settings-form';

/** A connected app's own list of settings, read by the engine from the installed app (world kind `settingsForm`). */
export type AppSettingsForm = {
  origin: 'schema' | 'files'; version?: string;
  pages: { id: string; label: string; description?: string; groups: string[] }[];
  groups: SettingsGroup[];
};

export const fieldsFromApp = (description: SettingsDescription) => description.fieldsFrom === 'app';

export async function readAppSettingsForm(home: string, signal?: AbortSignal): Promise<AppSettingsForm | undefined> {
  const response = await fetch('/api/world?' + new URLSearchParams({ home, kind: 'settingsForm' }), { signal });
  if (!response.ok) throw new Error('Settings are unavailable.');
  const snapshot: { entities?: { ref: { home: string; kind: string }; entity: AppSettingsForm }[] } = await response.json();
  return snapshot.entities?.find(row => row.ref.home === home && row.ref.kind === 'settingsForm')?.entity;
}

/** The shipped page text (title, labels, commit) with the app's own pages and groups. */
export function withAppSettings(description: SettingsDescription, form: AppSettingsForm): SettingsDescription {
  return { ...description, groups: form.groups, pages: form.pages.map(page => ({
    id: page.id, label: page.label, groups: page.groups, description: page.description ?? '', category: '', icon: 'general' as const })) };
}

/** One group per page, for the compact form that lists groups as its categories. */
export function asCategories(description: SettingsDescription): SettingsDescription {
  if (!description.pages?.length) return description;
  const { pages, defaultPage: _, ...rest } = description;
  return { ...rest, groups: pages.map(page => ({ id: page.id, label: page.label,
    fields: page.groups.flatMap(id => description.groups.find(group => group.id === id)?.fields ?? []) }))
    .filter(group => group.fields.length) };
}

/** The description with the app's own list once the engine has read it; the shipped one when it carries its fields. */
export function useAppSettingsDescription(home: string, description: SettingsDescription, connected = true) {
  const fromApp = fieldsFromApp(description);
  const [form, setForm] = useState<AppSettingsForm | null>();
  useEffect(() => {
    if (!fromApp || !connected) { setForm(undefined); return; }
    const controller = new AbortController();
    readAppSettingsForm(home, controller.signal).then(found => { if (!controller.signal.aborted) setForm(found ?? null); },
      () => { if (!controller.signal.aborted) setForm(null); });
    return () => controller.abort();
  }, [home, fromApp, connected]);
  return { description: fromApp ? form ? withAppSettings(description, form) : undefined : description, loading: fromApp && form === undefined };
}
