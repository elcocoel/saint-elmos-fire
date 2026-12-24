import { PencilSimple, TerminalWindow } from '@phosphor-icons/react';
import { useState } from 'react';
import {
  SettingsButton, SettingsDialog, SettingsField, SettingsFold, SettingsForm, SettingsFormField, SettingsNote, SettingsRow, SettingsSwitchRow,
} from '@elmo/ui/settings/parts';
import type { SettingChanges, SettingReading } from './settings-form';
import { inspectSshHostDraft, normalizeSshHostDraft } from './ssh-host-draft';

const prefix = 'sshTargets.';
const unknown = 'Use SSH default';
const textFields = [
  { id: 'label', label: 'Label', max: 200 },
  { id: 'host', label: 'Host or alias', max: 512 },
  { id: 'username', label: 'Username', max: 200 },
  { id: 'port', label: 'Port', max: 5 },
  { id: 'identityFile', label: 'Identity File', max: 4096 },
  { id: 'proxyCommand', label: 'Proxy Command', max: 4096 },
  { id: 'jumpHost', label: 'Jump Host', max: 1024 },
] as const;
const toggles = [
  { id: 'systemSshConnectionReuse', label: 'Reuse SSH connection for faster setup' },
  { id: 'systemSshProxyConnectionReuse', label: 'Reuse one proxy connection' },
  { id: 'reconnectOnLaunch', label: 'Reconnect on launch' },
  { id: 'allowRemoteCliControl', label: 'Allow this host to control Orca browser tabs in its workspaces' },
] as const;
const fields = [...textFields, ...toggles];
type Host = Record<(typeof fields)[number]['id'], string>;
type SelectedHost = { id: string; index: number; editable: boolean; configAlias?: string; values: Host };

function HostDialog({ row, windows, close, apply }: {
  row: SelectedHost; windows: boolean; close: () => void; apply: (host: Host) => boolean;
}) {
  const [draft, setDraft] = useState(row.values);
  const [issue, setIssue] = useState('');
  const dirty = fields.some(field => draft[field.id] !== row.values[field.id]);
  const [advanced, setAdvanced] = useState(() => Boolean(row.values.proxyCommand || row.values.jumpHost
    || row.values.systemSshConnectionReuse === 'Off' || row.values.systemSshProxyConnectionReuse === 'On'
    || row.values.reconnectOnLaunch === 'Off' || row.values.allowRemoteCliControl === 'Off'));
  function save() {
    if (!row.editable) return;
    const parsed = inspectSshHostDraft(draft, row.configAlias);
    if (!parsed) { setIssue('Enter an SSH host and a port from 1 to 65535.'); return; }
    if (!apply(parsed)) setIssue('The host changed. Open it again.');
  }
  const input = (field: (typeof textFields)[number]) => <SettingsFormField key={field.id} label={field.id === 'host' ? 'Host or alias *' : field.label}
    wide={field.id === 'identityFile' || field.id === 'proxyCommand' || field.id === 'jumpHost'}>
    <SettingsField label={field.label} value={draft[field.id]} readOnly={!row.editable} width="wide"
      {...(field.id === 'port' ? { type: 'number', min: 1, max: 65535 } : { maxLength: field.max })} required={field.id === 'host'}
      onBlur={field.id === 'host' && row.editable ? () => setDraft(normalizeSshHostDraft) : undefined}
      onChange={event => { setDraft({ ...draft, [field.id]: event.target.value }); setIssue(''); }} />
  </SettingsFormField>;
  return <SettingsDialog title={row.editable ? 'Edit SSH host' : 'SSH host'} icon={<TerminalWindow aria-hidden />} hold={dirty} onClose={close}>
    {row.editable && <SettingsNote>Changes apply on next connect.</SettingsNote>}
    <SettingsForm columns submit={row.editable && 'Save Changes'} cancel={row.editable ? 'Cancel' : 'Close'} onCancel={close} onSubmit={save}>
      {textFields.slice(0, 5).map(input)}
      <SettingsFold data-wide="" label="Advanced" open={advanced} onToggle={setAdvanced}>
        {textFields.slice(5).map(input)}
        {toggles.filter(field => windows || field.id !== 'systemSshProxyConnectionReuse').map(field => <SettingsSwitchRow key={field.id} label={field.label}
          checked={draft[field.id] === 'On'} disabled={!row.editable || field.id === 'systemSshProxyConnectionReuse' && draft.systemSshConnectionReuse !== 'On'}
          onToggle={() => setDraft({ ...draft, [field.id]: draft[field.id] === 'On' ? 'Off' : 'On' })} />)}
      </SettingsFold>
      {issue && <SettingsNote data-wide="" tone="error">{issue}</SettingsNote>}
    </SettingsForm>
  </SettingsDialog>;
}

export function SettingsSshHosts({ readings, pending, editable, stage }: {
  readings: Record<string, SettingReading>; pending: SettingChanges; editable: boolean;
  stage: (id: string, value: string[]) => void;
}) {
  const [editing, select] = useState<SelectedHost>();
  const hosts = readings[prefix + 'label']?.hostList;
  function column(id: string, includeDraft = true) {
    const value = (includeDraft ? pending[prefix + id] : undefined) ?? readings[prefix + id]?.value;
    return Array.isArray(value) ? value : [];
  }
  function current(index: number): Host {
    const original = column('label', false)[index] + ' · ';
    return Object.fromEntries(fields.map(({ id }) => {
      const cell = column(id)[index] ?? '';
      const value = id === 'label' ? cell : cell.startsWith(original) ? cell.slice(original.length) : '';
      return [id, id !== 'label' && value === unknown ? '' : value];
    })) as Host;
  }
  const close = () => select(undefined);
  function apply(next: Host) {
    if (!editing || !editable) return false;
    const target = hosts?.targets[editing.index];
    if (!target?.editable || target.id !== editing.id || target.configAlias !== editing.configAlias
      || JSON.stringify(current(editing.index)) !== JSON.stringify(editing.values)) return false;
    const originalLabel = column('label', false)[editing.index];
    for (const { id } of fields) {
      const value = next[id].trim();
      if (value === editing.values[id]) continue;
      const cells = [...column(id)];
      if (editing.index >= cells.length) continue;
      cells[editing.index] = id === 'label' ? value : `${originalLabel} · ${value || (id === 'username' ? '' : unknown)}`;
      stage(prefix + id, cells);
    }
    close();
    return true;
  }
  if (!hosts?.targets.length) return <SettingsNote>No SSH hosts</SettingsNote>;
  return <>
    {hosts.targets.map((host, index) => {
      const values = current(index);
      const canEdit = host.editable && editable;
      const address = [values.username && values.username + '@', values.host, values.port && ':' + values.port].filter(Boolean).join('');
      return <SettingsRow key={host.id} label={values.label} description={<code>{address}</code>}>
        <SettingsButton label={`${canEdit ? 'Edit' : 'View'} ${values.label}`} humanOnly icon={canEdit && <PencilSimple aria-hidden />}
          onClick={() => select({ id: host.id, index, editable: canEdit, configAlias: host.configAlias, values })}>{canEdit ? 'Edit' : 'View'}</SettingsButton>
      </SettingsRow>;
    })}
    {editing && <HostDialog row={editing} windows={hosts.windows} close={close} apply={apply} />}
  </>;
}
