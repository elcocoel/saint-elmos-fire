import { useEffect, useState, type ReactNode } from 'react';
import { SettingsPage, SettingsRow } from '@elmo/ui/SettingsPage';
import { ArrowClockwise } from '@phosphor-icons/react';
import { ActionConfirm } from '@elmo/ui/ActionConfirm';
import { applyUpdate, readyKind } from '@elmo/side-pane/update-link';
import { UpdatingLine } from '@elmo/side-pane/UpdatingLine';
import { invokeViewCommand } from '@elmo/side-pane/view-command';
import { fireApp } from '@elmo/ui/client-platform';

const caps = { preferences: 'update.preferences', control: 'update.control', status: 'update.status' };
const channels = { stable: 'Stable', beta: 'Beta' };
const delays = [0, 1, 3, 7, 14, 30].map(days => ({
  value: String(days), label: days ? `${days} day${days === 1 ? '' : 's'}` : 'None',
}));
type ReleasePreferences = { channel: keyof typeof channels; delayDays: number; version?: string; shell?: string };
type ReleaseStatus = { available?: boolean; availableAt?: string; release?: string; releaseIdentity?: string;
  stagedVersion?: string; stagedIdentity?: string;
  needsShell?: boolean; shellRelease?: boolean; restart?: boolean; frame?: boolean; frameVersion?: string; page?: boolean };
type PairedServer = { id: string; name: string; managed: boolean };
type ServerStatus = { activeVersion?: string | null; outcome?: string; reason?: string; terminals?: { live?: number | null } };
type Pending = { label: string; detail?: string; trigger: HTMLElement; work: () => Promise<void> };

function support(method: string) {
  return window.fireShell?.capabilities.includes(method) === true;
}
async function shell<T>(method: string, fields: Record<string, unknown> = {}) {
  if (!support(method)) throw new Error('Requires a newer Fire desktop app.');
  return await window.fireShell?.send({ type: method, ...fields }) as T;
}
function Row({ label, description, children }: { label: string; description?: ReactNode; children: ReactNode }) {
  return <SettingsRow label={label} description={description}><span className="fm-update-actions">{children}</span></SettingsRow>;
}
function Action({ children, label, disabled, onClick }: {
  children: string; label?: string; disabled?: boolean; onClick: (button: HTMLButtonElement) => void;
}) {
  return <button type="button" className="fm-overlay-control" aria-label={label} disabled={disabled}
    onClick={event => { if (event.nativeEvent.isTrusted) onClick(event.currentTarget); }}>{children}</button>;
}
function Choices({ name, description, options, value, busy, choose }: {
  name: string; description?: string; options: { value: string; label: string }[]; value?: string; busy: boolean;
  choose: (value: string, button: HTMLButtonElement, label: string) => void;
}) {
  return <SettingsRow label={name} description={description}>{({ labelId }) =>
    <div className="fm-segmented" role="radiogroup" aria-labelledby={labelId}>
      {options.map(option => <button type="button" role="radio" key={option.value} aria-checked={option.value === value}
        disabled={busy || value === undefined} onClick={event => {
          if (event.nativeEvent.isTrusted && option.value !== value) choose(option.value, event.currentTarget, option.label);
        }}>{option.label}</button>)}
    </div>}</SettingsRow>;
}
function statusLine(status: ReleaseStatus) {
  if (status.frame || status.restart) return status.page && !status.frame ? 'Ready to reload' : 'Ready to restart';
  if (status.availableAt) {
    const date = new Date(status.availableAt);
    return Number.isNaN(date.valueOf()) ? 'Release on hold' : 'On hold until ' + date.toLocaleDateString(undefined, { dateStyle: 'medium' });
  }
  if (status.needsShell) return 'Requires a newer Fire desktop app.';
  return status.available ? 'Update available' : 'Up to date';
}

export function ReleaseUpdates() {
  const [prefs, setPrefs] = useState<ReleasePreferences>();
  const [status, setStatus] = useState<ReleaseStatus>();
  const [servers, setServers] = useState<PairedServer[]>([]);
  const [statuses, setStatuses] = useState<Record<string, ServerStatus>>({});
  const [pending, setPending] = useState<Pending>();
  const [busy, setBusy] = useState(false);
  const [updating, setUpdating] = useState(false);
  const [notice, setNotice] = useState('');
  const desktop = support(caps.preferences) && support(caps.control);
  // Fire for iPad and iPhone: which build of the app is showing this page (every build says version 0.1.0)
  const [app] = useState(fireApp);
  useEffect(() => {
    const abort = new AbortController();
    if (desktop) {
      void Promise.all([shell<ReleasePreferences>(caps.preferences), shell<ReleaseStatus>(caps.status)]).then(([next, release]) => {
        if (!abort.signal.aborted) { setPrefs(next); setStatus(release); }
      }).catch(() => { if (!abort.signal.aborted) setNotice('Could not read Fire update settings.'); });
      window.addEventListener('fire:update.status', update);
    }
    function update(event: Event) {
      const value = (event as CustomEvent<ReleaseStatus>).detail;
      if (value && typeof value === 'object') setStatus(value);
    }
    void fetch('/api/settings/updates/servers', { signal: abort.signal }).then(async response => {
      if (!response.ok) throw new Error('Could not read paired servers.');
      const body = await response.json() as { servers: PairedServer[] };
      if (!abort.signal.aborted) setServers(body.servers);
    }).catch(() => { if (!abort.signal.aborted) setNotice('Could not read paired servers.'); });
    return () => { abort.abort(); window.removeEventListener('fire:update.status', update); };
  }, [desktop]);
  function request(label: string, trigger: HTMLElement, work: Pending['work'], detail?: string) {
    setPending({ label, trigger, work, detail });
  }
  async function save(fields: Record<string, unknown>) {
    await shell(caps.preferences, { ...fields, confirmed: true });
    const [saved, release] = await Promise.all([shell<ReleasePreferences>(caps.preferences), shell<ReleaseStatus>(caps.status)]);
    setPrefs(saved);
    setStatus(release);
  }
  async function control(action: string, version?: string, identity?: string) {
    const result = await shell<ReleaseStatus | true>(caps.control, { action,
      ...(version ? { version, identity } : {}), confirmed: true });
    if (result && result !== true) setStatus(result);
  }
  async function checkServers(selected: readonly PairedServer[], update: boolean) {
    const outcomes: Record<string, ServerStatus> = {};
    for (const server of selected) {
      try {
        if (update) {
          const reply = await invokeViewCommand('managedServer.update', undefined, { selector: server.id, force: false }) as ServerStatus;
          if (!reply?.outcome) throw new Error('No result');
          outcomes[server.id] = reply;
        }
        const status = await invokeViewCommand('managedServer.status', undefined, { selector: server.id }) as ServerStatus;
        outcomes[server.id] = { ...status, ...outcomes[server.id] };
      } catch {
        if (!outcomes[server.id]) outcomes[server.id] = { outcome: 'unavailable' };
      }
    }
    setStatuses(previous => ({ ...previous, ...outcomes }));
  }
  const updateable = servers.filter(server => server.managed && statuses[server.id] && statuses[server.id].outcome !== 'unavailable');
  const ready = status && readyKind(status);
  const staged = status?.frame ? status.frameVersion : status?.stagedVersion;
  async function apply() {
    const host = window.fireShell;
    if (!host || !ready || !staged || !status?.stagedIdentity) throw new Error('No release is ready.');
    const capabilities = ['update.apply', ...host.capabilities.filter(capability => capability === 'voice.state')];
    const problem = await applyUpdate({ capabilities, send: message => message.type === 'update.apply'
      ? control('apply', staged, status.stagedIdentity)
      : host.send(message) }, ready, undefined, undefined, undefined, setUpdating);
    if (problem) throw new Error(problem);
  }
  return <>
    {desktop && <SettingsPage title="Fire updates" humanOnly card>
      <Row label={`Version ${prefs?.version?.slice(0, 12) || '—'}`} description={status && !status.availableAt ? statusLine(status) + (prefs?.shell ? ` · App ${prefs.shell}` : '') : 'Reading…'}>
        <Action disabled={busy} label="Check for updates" onClick={trigger => request('Check for updates', trigger, () => control('check'))}>Check</Action>
        <Action disabled={busy} onClick={trigger => request('Release notes', trigger, () => control('releaseNotes'))}>Release notes</Action>
      </Row>
      <Choices name="Update delay" description="How long a release waits before Fire installs it." options={delays} value={prefs && String(prefs.delayDays)}
        busy={busy} choose={(value, trigger, label) => request('Set update delay', trigger,
          () => save({ setting: 'delay', days: Number(value) }), label)} />
      {status?.availableAt && <Row label={`Release ${status.release?.slice(0, 12) ?? ''}`} description={statusLine(status)}>
        {status.release && <Action disabled={busy || !status.releaseIdentity} onClick={trigger => request('Skip delay once', trigger,
          () => control('skipDelay', status.release, status.releaseIdentity), status.release?.slice(0, 12))}>Skip delay once</Action>}
      </Row>}
      <Choices name="Release channel" description="Which releases Fire installs." options={Object.entries(channels).map(([value, label]) => ({ value, label }))}
        value={prefs?.channel} busy={busy} choose={(channel, trigger, label) => request('Change release channel', trigger,
          () => save({ setting: 'channel', channel }), label)} />
      {(staged || (status?.release && !status.availableAt)) && <Row label="Release build" description={(staged ?? status?.release)?.slice(0, 12)}>
        {ready && <Action disabled={busy || !staged || !status?.stagedIdentity} onClick={trigger => request(ready === 'page' ? 'Reload to update' : 'Restart to update',
          trigger, apply, staged?.slice(0, 12))}>
          {ready === 'page' ? 'Reload to update' : 'Restart to update'}
        </Action>}
        {!ready && status?.release && !status.needsShell && !status.shellRelease &&
          <Action disabled={busy || !status.releaseIdentity} onClick={trigger => request('Download', trigger,
            () => control('download', status.release, status.releaseIdentity), status.release?.slice(0, 12))}>Download</Action>}
      </Row>}
    </SettingsPage>}

    {app && <SettingsPage title="Fire updates" card>
      <SettingsRow label="Fire for iPad and iPhone" description={app.build ? `Build ${app.build}` : 'Build 5 or earlier'} />
    </SettingsPage>}

    {servers.length > 0 && <SettingsPage title="Paired server updates" humanOnly card>
      {servers.map(server => {
        const row = statuses[server.id];
        return <Row key={server.id} label={server.name} description={!server.managed ? 'Outside Fire’s control'
          : row?.outcome ? row.outcome.replaceAll('-', ' ').replace(/^./, letter => letter.toUpperCase()) : row ? 'Checked' : 'Unchecked'}>
          {row?.activeVersion && <code>{row.activeVersion}</code>}
        </Row>;
      })}
      <Row label="All paired servers" description="Check each server, or update the ones Fire manages.">
        <Action disabled={busy || !servers.some(server => server.managed)} label="Check for server updates" onClick={trigger => request('Check for server updates', trigger,
          () => checkServers(servers.filter(server => server.managed), false))}>Check</Action>
        <Action disabled={busy || !updateable.length} label="Update all paired servers" onClick={trigger => request('Update all paired servers', trigger,
          () => checkServers(updateable, true), updateable.map(row => row.name).join(', '))}>Update all</Action>
      </Row>
    </SettingsPage>}
    {updating && <UpdatingLine />}
    {notice && <p role="status"><ArrowClockwise size={14} aria-hidden /> {notice}</p>}
    {pending && <ActionConfirm pending={{ action: { label: pending.label }, trigger: pending.trigger,
      title: pending.detail, cancelLabel: 'Cancel' }} destructive={false} onClose={() => setPending(undefined)}
      onConfirm={event => {
        if (!event.nativeEvent.isTrusted) return;
        const action = pending.work;
        setPending(undefined);
        setBusy(true);
        setNotice('');
        void action().catch(error => setNotice(error instanceof Error ? error.message : 'Update unavailable.')).finally(() => setBusy(false));
      }} />}
  </>;
}
