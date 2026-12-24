// Orca General → Open In Apps, ccd4592. MIT, Copyright (c) 2026 Lovecast Inc.
import { useEffect, useRef, useState } from 'react';
import { AppWindow, CaretDown, Pencil, Trash } from '@phosphor-icons/react';
import {
  SettingsButton, SettingsControls, SettingsField, SettingsFold, SettingsForm, SettingsFormField, SettingsNote, SettingsRow, SettingsSwitch,
} from '@elmo/ui/settings/parts';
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

  return <SettingsFold label="Open in" description="Apps in a workspace’s Open in menu." value={error || (config
    ? apps.filter(app => app.enabled).map(app => app.label).join(', ') || 'No apps enabled' : 'Loading…')}>
    {menu && <PopupMenu anchor={menu} point="bottom-end" label="Add app" close={() => setMenu(undefined)}
      // Inside Settings' panel (a dialog role on the setup surface, not a <dialog>): a menu left in the body sits under it.
      portal={menu.closest<HTMLElement>('dialog, [role="dialog"]') ?? undefined} items={[
        ...presets.map(app => ({ key: app.id, label: app.label, disabled: apps.some(row => row.id === app.id),
          action: () => void update([...apps, { ...app, enabled: true }]) })),
        { label: 'Custom app', action: () => setEdit({ id: crypto.randomUUID(), label: '', command: '', enabled: true }) },
      ]} />}
    {!config && !error && <SettingsNote live>Loading…</SettingsNote>}
    {error && <SettingsNote tone="error">{error}</SettingsNote>}
    {apps.map(app => <SettingsRow key={app.id} lead={<AppWindow aria-hidden />} label={app.label} description={<code title={app.command}>{app.command}</code>}><SettingsControls>
      <SettingsSwitch label={app.label} checked={app.enabled} disabled={busy || !!edit}
        onToggle={() => void update(apps.map(row => row.id === app.id ? { ...row, enabled: !row.enabled } : row))} />
      <SettingsButton icon={<Pencil aria-hidden />} label={`Edit ${app.label}`} disabled={busy || !!edit} onClick={() => setEdit(app)} />
      <SettingsButton icon={<Trash aria-hidden />} label={`Remove ${app.label}`} disabled={busy || !!edit}
        onClick={event => setRemove({ app, anchor: event.currentTarget })} />
    </SettingsControls></SettingsRow>)}
    <SettingsRow label="Add an app" description="An editor, or any command that opens a folder.">
      <SettingsButton menu expanded={!!menu} disabled={!canAdd} onClick={event => setMenu(menu ? undefined : event.currentTarget)}>Add app <CaretDown aria-hidden /></SettingsButton>
    </SettingsRow>
    {edit && <SettingsForm submit="Save" busy={busy} onCancel={() => setEdit(undefined)} onSubmit={saveEdit}>
      <SettingsFormField label="Menu label"><SettingsField value={edit.label} maxLength={80} required
        onChange={event => setEdit({ ...edit, label: event.target.value })} /></SettingsFormField>
      <SettingsFormField label="Terminal command"><SettingsField value={edit.command} maxLength={1024} spellCheck={false} required
        onChange={event => setEdit({ ...edit, command: event.target.value })} /></SettingsFormField>
    </SettingsForm>}
    {remove && <ActionConfirm pending={{ action: { label: 'Remove app' }, title: remove.app.label, trigger: remove.anchor }}
      portal={remove.anchor.closest('dialog') ?? undefined}
      onClose={() => setRemove(undefined)} onConfirm={() => void update(apps.filter(app => app.id !== remove.app.id))} />}
  </SettingsFold>;
}
