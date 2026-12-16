import { useEffect, useMemo, useState } from 'react';
import { fieldsFromApp, readAppSettingsForm, withAppSettings } from '@elmo/side-pane/app-settings-form';
import type { SettingField, SettingsDescription, SettingsGroup } from '@elmo/side-pane/settings-form';
import { shortcutsEnabled } from '@elmo/ui/shortcuts';
import ownedSettings from '../../../../packages/saint-elmo-contract/world/homes/orca/owned-settings.json';
import shortcutSources from '../../../../packages/saint-elmo-contract/world/homes/shortcut-sources.json';

// A connected app's settings keep that app's own pages, groups, names and order.
// Each app's pages show all of its settings, as the app lists them; for what Fire also sets (look, notifications,
// updates), Fire's setting wins inside Fire and the app's own row stays. Orca keeps its current list of what Fire
// leaves out (its `excludedSettings`, its `unified` marks and the shortcut fields) until Orca has a list of its own.

export type OwnPage = { id: string; label: string; groups: string[]; description?: string };
export type LeftOut = { id: string; label: string; kind: string };
export type OwnSettings = { home: string; description: SettingsDescription; pages: OwnPage[]; leftOut: LeftOut[] };

const shortcuts = 'Keyboard shortcuts', terminalFeel = 'Terminal feel', mcp = 'Tools for agents (MCP)';
const markedKinds: Record<NonNullable<SettingField['unified']>, string> = { mcp, notifications: 'Notifications', terminal: terminalFeel };
const shortcutFields: Partial<Record<string, readonly { fields: string[] }[]>> = shortcutSources;

/** Why Fire leaves this Orca setting out of Orca's pages, or nothing when it stays. */
export function orcaLeaveOutKind(field: SettingField, options = { mcp: true, shortcuts: true }): string | undefined {
  if (field.unified && (field.unified !== 'mcp' || options.mcp)) return markedKinds[field.unified];
  if (options.shortcuts && shortcutFields.orca?.some(source => source.fields.includes(field.id))) return shortcuts;
  return undefined;
}

/** Two page names one list mustn't hold both of: the same words, or both about MCP ("MCP" and "MCP servers"). */
export function nearSameName(a: string, b: string) {
  const plain = (label: string) => label.toLowerCase().replace(/[^a-z0-9]/g, '');
  const x = plain(a), y = plain(b);
  return x === y || (x.includes('mcp') && y.includes('mcp'));
}

/** The app's own pages: its declared pages, or each of its categories as a page, or one page of everything. */
export function ownSettings(source: SettingsDescription, leave: (field: SettingField) => string | undefined = () => undefined): OwnSettings {
  const leftOut: LeftOut[] = [];
  const kept = source.groups.flatMap(group => {
    const fields = group.fields.filter(field => {
      const kind = leave(field);
      if (kind) leftOut.push({ id: field.id, label: field.label, kind });
      return !kind;
    });
    return fields.length ? [{ ...group, fields }] : [];
  });
  const byCategory = !source.pages?.length && !!source.categoryLabel;
  const declared: OwnPage[] = source.pages?.length ? source.pages.map(({ id, label, groups, description }) => ({ id, label, groups,
    ...(description && source.fieldsFrom === 'app' ? { description } : {}) }))
    : byCategory ? source.groups.map(group => ({ id: group.id, label: group.label ?? source.title, groups: [group.id] }))
    : [{ id: 'settings', label: source.title, groups: source.groups.map(group => group.id) }];
  const ids = new Set(kept.map(group => group.id));
  const pages = declared.map(page => ({ ...page, groups: page.groups.filter(id => ids.has(id)) })).filter(page => page.groups.length);
  // A category that is its own page already carries the group's name as the page title.
  const groups: SettingsGroup[] = byCategory ? kept.map(({ label: _, ...group }) => group) : kept;
  return { home: source.home, leftOut, pages, description: { ...source, groups,
    defaultPage: pages.some(page => page.id === source.defaultPage) ? source.defaultPage : pages[0]?.id,
    // A line the installed app gives a page (Gemini's "Settings configured remotely by enterprise admins.") stays.
    pages: pages.map(page => ({ ...page, description: page.description ?? '', category: '', icon: 'general' as const })) } };
}

// Fire's presentation of Orca's own groups (the settings design): provider icons, and long recipes folded away.
const accountAgents: Record<string, string> = { claudeAccount: 'claude', codexAccount: 'codex', opencodeAccount: 'opencode-go', minimaxAccount: 'minimax' };
const folded = new Set(['minimaxAccount', 'commitMessage', 'pullRequest', 'fixCommitFailure', 'fixPushFailure', 'fixChecks',
  'resolveConflicts', 'resolveComments', 'reviewDefaults']);
const orcaDescription = { ...ownedSettings, groups: ownedSettings.groups.map(group => ({ ...group,
  ...(group.id === 'agentLaunch' ? { label: 'Advanced', collapsed: true as const } : {}),
  ...(accountAgents[group.id] ? { agent: accountAgents[group.id] } : {}),
  ...(folded.has(group.id) ? { collapsed: true as const } : {}),
})) } as SettingsDescription;

const options = { mcp: import.meta.env?.VITE_MCP_CONNECTORS !== '0', shortcuts: shortcutsEnabled };

export function appOwnSettings(source: SettingsDescription): OwnSettings {
  return source.home === 'orca' ? ownSettings(source.section === 'owned-settings' ? orcaDescription : source,
    field => orcaLeaveOutKind(field, options)) : ownSettings(source);
}

export const orcaOwnSettings = appOwnSettings(ownedSettings as SettingsDescription);

// Every connected app that ships settings data (`homes/<app>/settings.json`); Orca's is `owned-settings.json`.
const shipped = import.meta.env ? Object.values(import.meta.glob<SettingsDescription>(
  '../../../../packages/saint-elmo-contract/world/homes/*/settings.json', { eager: true, import: 'default' })) : [];

const shippedForms = shipped.filter(description => description.version === 1 && description.kind === 'settings-form' && description.home !== 'orca');

/** The settings each app ships with its fields. An app whose fields come from the installed app is in `useAppSettings`. */
export const appSettings: Readonly<Record<string, OwnSettings>> = Object.fromEntries([orcaOwnSettings,
  ...shippedForms.filter(description => !fieldsFromApp(description)).map(appOwnSettings)].map(settings => [settings.home, settings]));

/** Every connected app's own settings: the shipped ones, and the lists the engine read from installed apps. */
export function useAppSettings(homes: readonly { id: string; state?: string }[]): Readonly<Record<string, OwnSettings>> {
  const wanted = shippedForms.filter(description => fieldsFromApp(description)
    && homes.some(home => home.id === description.home && home.state === 'connected'));
  const key = wanted.map(description => description.home).join(' ');
  const [read, setRead] = useState<Record<string, OwnSettings>>({});
  useEffect(() => {
    const controller = new AbortController();
    for (const description of wanted) {
      readAppSettingsForm(description.home, controller.signal).then(form => {
        if (form && !controller.signal.aborted) setRead(current => ({ ...current,
          [description.home]: appOwnSettings(withAppSettings(description, form)) }));
      }, () => undefined);
    }
    return () => controller.abort();
  }, [key]);
  return useMemo(() => ({ ...appSettings, ...Object.fromEntries(Object.entries(read)
    .filter(([home]) => wanted.some(description => description.home === home))) }), [read, key]);
}
