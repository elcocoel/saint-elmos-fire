import { useEffect, useRef, useState, type ReactNode } from 'react';
import { DisclosureSummary } from '@elmo/ui/DisclosureSummary';
import { SettingsFoldLabel, SettingsRow, SettingsSwitchRow } from '@elmo/ui/SettingsPage';
import { Trash } from '@phosphor-icons/react';
import { ActionConfirm } from '@elmo/ui/ActionConfirm';
import { EffortSegments } from '@elmo/ui/orca/components/native-chat/ModelChoiceList';
import { readWorkspaceDefaults, watchWorkspaceDefaults, WORKSPACE_DEFAULTS, workspaceDefaultsSaved, type Visibility, type WorkspaceDefaults, type WorktreeSource } from '@elmo/side-pane/workspace-preferences';

const sources = [
  { id: 'claude', label: 'Claude Code', path: '.claude/worktrees/*' },
  { id: 'gsd', label: 'GSD', path: '.gsd-workspaces/*' },
] as const;

const sourceVisibility = [{ value: 'show', label: 'Show' }, { value: 'hide', label: 'Hide' }] as const;

function SourceRow({ label, path, value, busy, choose, action }: {
  label: string; path: string; value: Visibility; busy: boolean; choose: (value: Visibility) => void; action?: ReactNode;
}) {
  return <SettingsRow label={label} description={path}>{({ labelId }) =>
    <span className="fm-worktree-source-actions">{action}
      <EffortSegments efforts={sourceVisibility} current={value} labelledBy={labelId} disabled={busy}
        onChoose={next => { if (next !== value) choose(next as Visibility); }} />
    </span>}
  </SettingsRow>;
}

function SwitchRow({ label, description, active, busy, change }: { label: string; description?: string; active: boolean; busy: boolean; change: () => void }) {
  return <SettingsSwitchRow label={label} description={description} checked={active} disabled={busy} onToggle={change} />;
}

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
  if (area === 'artifacts') return <section aria-label="Artifacts" data-surface-human-only="">
    <SwitchRow label="Allow publishing public artifact links" description="Fire may share or publish an artifact at a public link."
      active={settings.allowArtifactPublishing} busy={busy}
      change={() => void save({ allowArtifactPublishing: !settings.allowArtifactPublishing })} />
    {error && <p role="alert">{error}</p>}
  </section>;
  if (area === 'nesting') return <section aria-label="Workspace creation" data-surface-human-only="">
    <SwitchRow label="Nest workspaces" description="Orca workspaces made from Fire go in a folder named after their repo."
      active={settings.nestWorkspaces} busy={busy} change={() => void save({ nestWorkspaces: !settings.nestWorkspaces })} />
    {error && <p role="alert">{error}</p>}
  </section>;

  const visibility = settings.worktreeVisibilityDefaults;
  const { sourcePreferences, external, customSources } = visibility;
  const saveVisibility = (patch: Partial<typeof visibility>, confirmed = false) =>
    save({ worktreeVisibilityDefaults: { ...visibility, ...patch } }, confirmed);

  const visibilities = [external, ...sources.map(source => sourcePreferences.builtIn[source.id] ?? external),
    ...customSources.map(source => sourcePreferences.custom[source.id] ?? external)];
  const summary = visibilities.every(value => value === 'hide') ? 'All hidden' : visibilities.every(value => value === 'show') ? 'All shown' : 'Custom';
  return <details className="fm-worktree-sources" aria-label="Workspace" data-surface-human-only="">
    <DisclosureSummary><SettingsFoldLabel label="Worktrees from other tools" description="Show or hide worktrees made by Claude Code, GSD and others." value={summary} /></DisclosureSummary>
    {sources.map(({ id, label, path }) => <SourceRow key={id} label={label} path={path}
      value={sourcePreferences.builtIn[id] ?? external} busy={busy}
      choose={next => void saveVisibility({ sourcePreferences: {
        ...sourcePreferences, builtIn: { ...sourcePreferences.builtIn, [id]: next },
      } })} />)}
    {customSources.map(source => {
      const label = source.rootPath.split(/[\\/]+/).filter(Boolean).at(-1) || 'Custom location';
      return <SourceRow key={source.id} label={label} path={`${source.rootPath.replace(/[\\/]+$/, '')}/*`}
        value={sourcePreferences.custom[source.id] ?? external} busy={busy}
        choose={next => void saveVisibility({ sourcePreferences: {
          ...sourcePreferences, custom: { ...sourcePreferences.custom, [source.id]: next },
        } })} action={<button type="button" className="fm-overlay-control" aria-label={`Remove ${label}`} disabled={busy}
          onClick={event => setRemove({ source, trigger: event.currentTarget })}><Trash aria-hidden /></button>} />;
    })}
    <SourceRow label="Other locations" path="Outside listed sources" value={external} busy={busy}
      choose={next => void saveVisibility({ external: next })} />
    <form className="fm-setting-row fr-row fm-worktree-root" onSubmit={async event => {
      event.preventDefault();
      const id = crypto.randomUUID();
      if (await saveVisibility({ customSources: [...customSources, { id, rootPath: sourcePath }],
        sourcePreferences: { ...sourcePreferences, custom: { ...sourcePreferences.custom, [id]: 'hide' } } })) setSourcePath('');
    }}>
      <span className="fr-row-text"><label className="fr-row-name" htmlFor="fm-worktree-root-input">Worktree root</label>
        <span className="fr-row-detail">Another folder of worktrees to list here.</span></span>
      <div>
        <input id="fm-worktree-root-input" className="fm-setting-field" ref={addLocation} value={sourcePath}
          onChange={event => setSourcePath(event.target.value)} required maxLength={4096} />
        <button className="fm-overlay-control" type="submit" disabled={busy || !sourcePath.trim() || customSources.length >= 32}>Add</button>
      </div>
    </form>
    {error && <p role="alert">{error}</p>}
    {remove && <ActionConfirm pending={{ action: { label: 'Remove' }, trigger: remove.trigger, title: remove.source.rootPath, cancelLabel: 'Cancel' }}
      portal={remove.trigger.closest('dialog') ?? undefined} onClose={() => setRemove(undefined)} onConfirm={() => {
        const { [remove.source.id]: _, ...custom } = sourcePreferences.custom;
        void saveVisibility({ customSources: customSources.filter(source => source.id !== remove.source.id),
          sourcePreferences: { ...sourcePreferences, custom } }, true).then(() =>
          requestAnimationFrame(() => addLocation.current?.focus({ preventScroll: true })));
        setRemove(undefined);
      }} />}
  </details>;
}
