import { CaretDown, PencilSimple, TerminalWindow } from '@phosphor-icons/react';
import { useId, useRef, useState, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import { useDismiss } from '@elmo/ui/dismiss';
import { SurfaceHead } from '@elmo/ui/SurfaceHead';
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
type SelectedHost = { id: string; index: number; editable: boolean; configAlias?: string; values: Host; trigger: HTMLButtonElement };

function HostDialog({ row, windows, close, apply }: {
  row: SelectedHost; windows: boolean; close: () => void; apply: (host: Host) => boolean;
}) {
  const [draft, setDraft] = useState(row.values);
  const [issue, setIssue] = useState('');
  const frame = useRef<HTMLDivElement>(null);
  const title = useId();
  const dirty = fields.some(field => draft[field.id] !== row.values[field.id]);
  const [advanced, setAdvanced] = useState(() => Boolean(row.values.proxyCommand || row.values.jumpHost
    || row.values.systemSshConnectionReuse === 'Off' || row.values.systemSshProxyConnectionReuse === 'On'
    || row.values.reconnectOnLaunch === 'Off' || row.values.allowRemoteCliControl === 'Off'));
  useDismiss(true, close, [frame], { outside: !dirty });
  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!row.editable) return;
    const parsed = inspectSshHostDraft(draft, row.configAlias);
    if (!parsed) { setIssue('Enter an SSH host and a port from 1 to 65535.'); return; }
    if (!apply(parsed)) setIssue('The host changed. Open it again.');
  }
  function input(field: (typeof textFields)[number]) {
    const wide = field.id === 'identityFile' || field.id === 'proxyCommand' || field.id === 'jumpHost';
    return <label className={wide ? 'fm-ssh-wide' : undefined} key={field.id}>
      <span>{field.label}{field.id === 'host' && <span aria-hidden> *</span>}</span>
      <input className="fm-setting-field" value={draft[field.id]} readOnly={!row.editable}
        {...(field.id === 'port' ? { type: 'number', min: 1, max: 65535 } : { maxLength: field.max })}
        required={field.id === 'host'} autoFocus={field.id === 'host'}
        onBlur={field.id === 'host' && row.editable ? () => setDraft(normalizeSshHostDraft) : undefined}
        onChange={event => { setDraft({ ...draft, [field.id]: event.target.value }); setIssue(''); }} />
    </label>;
  }
  return createPortal(<div className="fm-backdrop">
    <div className="fm-window fm-ssh-host-window" role="dialog" aria-modal="true" aria-labelledby={title}
      data-surface-human-only="" ref={frame}>
      <SurfaceHead id={title} title={row.editable ? 'Edit SSH host' : 'SSH host'} icon={<TerminalWindow aria-hidden />} onClose={close} />
      <form onSubmit={save}>
        <div className="fm-window-body fm-ssh-host-fields">
          {row.editable && <p className="fm-ssh-wide fm-ssh-apply-note">Changes apply on next connect.</p>}
          {textFields.slice(0, 5).map(input)}
          <details className="fm-ssh-wide" open={advanced} onToggle={event => setAdvanced(event.currentTarget.open)}>
            <summary>Advanced<CaretDown aria-hidden /></summary>
            <div className="fm-ssh-host-fields">
              {textFields.slice(5).map(input)}
              {toggles.filter(field => windows || field.id !== 'systemSshProxyConnectionReuse').map(field =>
                <div key={field.id} className="fm-ssh-wide fm-settings-row">
                  <span>{field.label}</span>
                  <button type="button" role="switch" aria-label={field.label} aria-checked={draft[field.id] === 'On'}
                    className="fm-view-switch" disabled={!row.editable || field.id === 'systemSshProxyConnectionReuse'
                      && draft.systemSshConnectionReuse !== 'On'}
                    onClick={() => setDraft({ ...draft, [field.id]: draft[field.id] === 'On' ? 'Off' : 'On' })}><span aria-hidden /></button>
                </div>)}
            </div>
          </details>
          {issue && <p className="fm-ssh-wide fm-settings-error" role="alert">{issue}</p>}
        </div>
        <footer className="fm-settings-footer">
          <button type="button" onClick={close}>{row.editable ? 'Cancel' : 'Close'}</button>
          {row.editable && <button type="submit">Save Changes</button>}
        </footer>
      </form>
    </div>
  </div>, document.body);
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
  function close() {
    editing?.trigger.focus();
    select(undefined);
  }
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
  if (!hosts?.targets.length) return <p className="fm-ssh-empty">No SSH hosts</p>;
  return <>
    {hosts.targets.map((host, index) => {
      const values = current(index);
      const canEdit = host.editable && editable;
      const address = [values.username && values.username + '@', values.host, values.port && ':' + values.port].filter(Boolean).join('');
      return <div className="fm-settings-row fm-ssh-host-row fr-row" key={host.id}>
        <div className="fm-settings-copy"><span>{values.label}</span><p><code>{address}</code></p></div>
        <button className="fm-overlay-control" type="button" aria-label={`${canEdit ? 'Edit' : 'View'} ${values.label}`}
          data-surface-human-only="" onClick={event => select({ id: host.id, index, editable: canEdit,
            configAlias: host.configAlias, values, trigger: event.currentTarget })}>
          {canEdit ? <><PencilSimple aria-hidden />Edit</> : 'View'}
        </button>
      </div>;
    })}
    {editing && <HostDialog row={editing} windows={hosts.windows} close={close} apply={apply} />}
  </>;
}
