// Orca General → Open In Apps, ccd4592. MIT, Copyright (c) 2026 Lovecast Inc.
import { useEffect, useRef, useState } from 'react';
import { AppWindow, CaretDown, Pencil, Trash } from '@phosphor-icons/react';
import { DisclosureSummary } from '@elmo/ui/DisclosureSummary';
import { SettingsFoldLabel, SettingsRow } from '@elmo/ui/SettingsPage';
import { ActionConfirm } from '@elmo/ui/ActionConfirm';
import { PopupMenu } from '@elmo/ui/PopupMenu';
import { loadOpenInApps, saveOpenInApps, type OpenInApp, type OpenInConfig } from './open-in-api';

const editors = [
  { id: 'vscode', label: 'VS Code', command: 'code' },
  { id: 'cursor', label: 'Cursor', command: 'cursor' },
  { id: 'zed', label: 'Zed', command: 'zed' },
  { id: 'devin-desktop', label: 'Devin Desktop', command: 'devin-desktop' },
  { id: 'antigravity-ide', label: 'Antigravity IDE', command: 'antigravity-ide' },
];

export default function OpenInSettings() {
  const [config, setConfig] = useState<OpenInConfig>();
  const [edit, setEdit] = useState<OpenInApp>();
  const [menu, setMenu] = useState<HTMLButtonElement>();
  const [remove, setRemove] = useState<{ app: OpenInApp; anchor: HTMLButtonElement }>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const saving = useRef(false);
  useEffect(() => {
    const controller = new AbortController();
    void loadOpenInApps(controller.signal).then(setConfig).catch(failure => {
      if (!controller.signal.aborted) setError(failure.message);
    });
    return () => controller.abort();
  }, []);

  async function update(apps: OpenInApp[]) {
    if (!config || saving.current) return;
    saving.current = true;
    setBusy(true);
    setError('');
    try {
      setConfig(await saveOpenInApps({ revision: config.revision, apps }));
      setEdit(undefined);
      setRemove(undefined);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Apps couldn’t be saved.');
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }

  const apps = config?.apps ?? [];
  const canAdd = !!config && apps.length < 8 && !edit && !busy;
  const presets = [...editors, ...(config?.presets ?? [])];
  const saveEdit = () => {
    if (!edit?.label.trim() || !edit.command.trim()) return;
    void update(apps.some(app => app.id === edit.id) ? apps.map(app => app.id === edit.id ? edit : app) : [...apps, edit]);
  };

  return <details className="fm-open-in-settings">
    <DisclosureSummary><SettingsFoldLabel label="Open in" description="Apps in a workspace’s Open in menu." value={error || (config
      ? apps.filter(app => app.enabled).map(app => app.label).join(', ') || 'No apps enabled'
      : 'Loading…')} /></DisclosureSummary>
    {menu && <PopupMenu anchor={menu} point="bottom-end" label="Add app" close={() => setMenu(undefined)}
      // Inside Settings' panel (a dialog role on the setup surface, not a <dialog>): a menu left in the body sits under it.
      portal={menu.closest<HTMLElement>('dialog, [role="dialog"]') ?? undefined} items={[
        ...presets.map(app => ({ key: app.id, label: app.label, disabled: apps.some(row => row.id === app.id),
          action: () => void update([...apps, { ...app, enabled: true }]) })),
        { label: 'Custom app', action: () => setEdit({ id: crypto.randomUUID(), label: '', command: '', enabled: true }) },
      ]} />}
    {!config && !error && <p role="status">Loading…</p>}
    {error && <p role="alert">{error}</p>}
    {apps.map(app => <div className="fm-setting-row fm-open-in-app fr-row" key={app.id}>
      <AppWindow aria-hidden />
      <div className="fm-open-in-description"><span>{app.label}</span><code title={app.command}>{app.command}</code></div>
      <button type="button" role="switch" className="fm-view-switch" aria-label={app.label}
        disabled={busy || !!edit} aria-checked={app.enabled}
        onClick={() => void update(apps.map(row => row.id === app.id ? { ...row, enabled: !row.enabled } : row))}><span aria-hidden /></button>
      <button type="button" className="fm-icon" aria-label={`Edit ${app.label}`} disabled={busy || !!edit}
        onClick={() => setEdit(app)}><Pencil aria-hidden /></button>
      <button type="button" className="fm-icon" aria-label={`Remove ${app.label}`} disabled={busy || !!edit}
        onClick={event => setRemove({ app, anchor: event.currentTarget })}><Trash aria-hidden /></button>
    </div>)}
    <SettingsRow label="Add an app" description="An editor, or any command that opens a folder.">
      <button type="button" className="fm-overlay-control" aria-haspopup="menu" aria-expanded={!!menu} disabled={!canAdd}
        onClick={event => setMenu(menu ? undefined : event.currentTarget)}>Add app <CaretDown aria-hidden /></button>
    </SettingsRow>
    {edit && <form className="fm-open-in-edit" onSubmit={event => { event.preventDefault(); saveEdit(); }}>
      <label>Menu label<input className="fm-setting-field" value={edit.label} maxLength={80} required
        onChange={event => setEdit({ ...edit, label: event.target.value })} /></label>
      <label>Terminal command<input className="fm-setting-field" value={edit.command} maxLength={1024} spellCheck={false} required
        onChange={event => setEdit({ ...edit, command: event.target.value })} /></label>
      <div>
        <button type="button" className="fm-overlay-control" disabled={busy} onClick={() => setEdit(undefined)}>Cancel</button>
        <button type="submit" className="fm-overlay-control" disabled={busy}>Save</button>
      </div>
    </form>}
    {remove && <ActionConfirm pending={{ action: { label: 'Remove app' }, title: remove.app.label, trigger: remove.anchor }}
      portal={remove.anchor.closest('dialog') ?? undefined}
      onClose={() => setRemove(undefined)} onConfirm={() => void update(apps.filter(app => app.id !== remove.app.id))} />}
  </details>;
}
