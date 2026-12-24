import { useEffect, useRef, useState } from 'react';
import {
  SettingsButton, SettingsChoice, SettingsControls, SettingsField, SettingsFold, SettingsNote, SettingsRow,
} from '@elmo/ui/settings/parts';
import { SettingsRows, type SettingRow } from '@elmo/ui/settings/described';
import { Trash } from '@phosphor-icons/react';
import { ActionConfirm } from '@elmo/ui/ActionConfirm';
import { readWorkspaceDefaults, watchWorkspaceDefaults, WORKSPACE_DEFAULTS, workspaceDefaultsSaved, type Visibility, type WorkspaceDefaults, type WorktreeSource } from '@elmo/side-pane/workspace-preferences';

const sources = [
  { id: 'claude', label: 'Claude Code', path: '.claude/worktrees/*' },
  { id: 'gsd', label: 'GSD', path: '.gsd-workspaces/*' },
] as const;

const sourceVisibility = [{ value: 'show', label: 'Show' }, { value: 'hide', label: 'Hide' }] as const;

export default function WorkspaceDefaultSettings({ area = 'sources' }: { area?: 'sources' | 'nesting' | 'artifacts' }) {
  const [settings, setSettings] = useState<WorkspaceDefaults>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [sourcePath, setSourcePath] = useState('');
  const [remove, setRemove] = useState<{ source: WorktreeSource; trigger: HTMLElement }>();
  const addLocation = useRef<HTMLInputElement>(null);
  useEffect(() => watchWorkspaceDefaults(setSettings).stop, []);

  async function save(patch: Partial<Omit<WorkspaceDefaults, 'revision'>>, confirmed = false) {
    if (!settings || busy) return false;
    setBusy(true);
    setError('');
    try {
      const response = await fetch(WORKSPACE_DEFAULTS, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...patch, revision: settings.revision, ...(confirmed && { confirmed: true }) }),
      });
      const next = await response.json() as WorkspaceDefaults & { error?: string };
      if (response.status === 409) workspaceDefaultsSaved(await readWorkspaceDefaults());
      if (!response.ok) throw new Error(next.error ?? 'Could not save workspace settings.');
      workspaceDefaultsSaved(next);
      return true;
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Could not save workspace settings.');
      return false;
    } finally { setBusy(false); }
  }

  if (!settings) return null;
  const failure = !!error && { kind: 'own' as const, id: 'error', piece: <SettingsNote tone="error">{error}</SettingsNote> };
  if (area === 'artifacts') return <SettingsRows rows={[{ kind: 'switch', name: 'Allow publishing public artifact links', userOnly: true,
    help: 'Fire may share or publish an artifact at a public link.', on: settings.allowArtifactPublishing, off: busy,
    set: allowArtifactPublishing => void save({ allowArtifactPublishing }) }, failure]} />;
  if (area === 'nesting') return <SettingsRows rows={[{ kind: 'switch', name: 'Nest workspaces', userOnly: true,
    help: 'Orca workspaces made from Fire go in a folder named after their repo.', on: settings.nestWorkspaces, off: busy,
    set: nestWorkspaces => void save({ nestWorkspaces }) }, failure]} />;

  const visibility = settings.worktreeVisibilityDefaults;
  const { sourcePreferences, external, customSources } = visibility;
  const saveVisibility = (patch: Partial<typeof visibility>, confirmed = false) =>
    save({ worktreeVisibilityDefaults: { ...visibility, ...patch } }, confirmed);

  const visibilities = [external, ...sources.map(source => sourcePreferences.builtIn[source.id] ?? external),
    ...customSources.map(source => sourcePreferences.custom[source.id] ?? external)];
  const summary = visibilities.every(value => value === 'hide') ? 'All hidden' : visibilities.every(value => value === 'show') ? 'All shown' : 'Custom';
  /** One place worktrees come from: shown or hidden, and a place the user added can go again. */
  const source = (id: string, name: string, path: string, value: Visibility, set: (value: Visibility) => void, custom?: WorktreeSource): SettingRow =>
    ({ kind: 'control', id, name, help: path, control: ({ labelId }) => <SettingsControls>
      {custom && <SettingsButton icon={<Trash aria-hidden />} label={`Remove ${name}`} disabled={busy}
        onClick={event => setRemove({ source: custom, trigger: event.currentTarget })} />}
      <SettingsChoice labelledBy={labelId} options={sourceVisibility} value={value} disabled={busy} onChange={next => { if (next !== value) set(next as Visibility); }} />
    </SettingsControls> });
  return <SettingsFold label="Worktrees from other tools" description="Show or hide worktrees made by Claude Code, GSD and others." value={summary} humanOnly>
    <SettingsRows rows={[
      ...sources.map(({ id, label, path }) => source(id, label, path, sourcePreferences.builtIn[id] ?? external, next =>
        void saveVisibility({ sourcePreferences: { ...sourcePreferences, builtIn: { ...sourcePreferences.builtIn, [id]: next } } }))),
      ...customSources.map(custom => source(custom.id, custom.rootPath.split(/[\\/]+/).filter(Boolean).at(-1) || 'Custom location',
        `${custom.rootPath.replace(/[\\/]+$/, '')}/*`, sourcePreferences.custom[custom.id] ?? external, next =>
          void saveVisibility({ sourcePreferences: { ...sourcePreferences, custom: { ...sourcePreferences.custom, [custom.id]: next } } }), custom)),
      source('other', 'Other locations', 'Outside listed sources', external, next => void saveVisibility({ external: next })),
    ]} />
    <SettingsRow label="Worktree root" description="Another folder of worktrees to list here." htmlFor="fm-worktree-root-input" onSubmit={async event => {
      event.preventDefault();
      if (busy || !sourcePath.trim() || customSources.length >= 32) return;
      const id = crypto.randomUUID();
      if (await saveVisibility({ customSources: [...customSources, { id, rootPath: sourcePath }],
        sourcePreferences: { ...sourcePreferences, custom: { ...sourcePreferences.custom, [id]: 'hide' } } })) setSourcePath('');
    }}><SettingsControls>
      <SettingsField id="fm-worktree-root-input" ref={addLocation} value={sourcePath} required maxLength={4096} onChange={event => setSourcePath(event.target.value)} />
      <SettingsButton type="submit" disabled={busy || !sourcePath.trim() || customSources.length >= 32}>Add</SettingsButton>
    </SettingsControls></SettingsRow>
    {error && <SettingsNote tone="error">{error}</SettingsNote>}
    {remove && <ActionConfirm pending={{ action: { label: 'Remove' }, trigger: remove.trigger, title: remove.source.rootPath, cancelLabel: 'Cancel' }}
      portal={remove.trigger.closest('dialog') ?? undefined} onClose={() => setRemove(undefined)} onConfirm={() => {
        const { [remove.source.id]: _, ...custom } = sourcePreferences.custom;
        void saveVisibility({ customSources: customSources.filter(source => source.id !== remove.source.id),
          sourcePreferences: { ...sourcePreferences, custom } }, true).then(() =>
          requestAnimationFrame(() => addLocation.current?.focus({ preventScroll: true })));
        setRemove(undefined);
      }} />}
  </SettingsFold>;
}
