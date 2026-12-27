import { useEffect, useState } from 'react';
import { SettingsNote } from '@elmo/ui/settings/parts';
import { SettingsGroups, type SettingRow } from '@elmo/ui/settings/described';
import { ActionConfirm } from '@elmo/ui/ActionConfirm';
import { applyUpdate, lookForUpdate, newerAppDownload, readyKind } from '@elmo/side-pane/update-link';
import { UpdatingLine } from '@elmo/side-pane/UpdatingLine';
import { invokeViewCommand } from '@elmo/side-pane/view-command';
import { fireApp } from '@elmo/ui/client-platform';
import { changelog, releaseNumber, releasesAnswer } from './release';

const caps = { preferences: 'update.preferences', control: 'update.control', status: 'update.status', versions: 'versions' };
const channels = { stable: 'Stable', beta: 'Beta' };
const delays = [0, 1, 3, 7, 14, 30].map(days => ({
  value: String(days), label: days ? `${days} day${days === 1 ? '' : 's'}` : 'None',
}));
type ReleasePreferences = { channel?: keyof typeof channels; delayDays?: number; version?: string };
type ReleaseStatus = { available?: boolean; availableAt?: string; release?: string; releaseIdentity?: string;
  stagedVersion?: string; stagedIdentity?: string;
  download?: string; needsShell?: boolean; shellRelease?: boolean; restart?: boolean; frame?: boolean; frameVersion?: string; page?: boolean };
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
const UP_TO_DATE = 'Up to date';
function statusLine(status: ReleaseStatus) {
  if (status.frame || status.restart) return status.page && !status.frame ? 'Ready to reload' : 'Ready to restart';
  if (status.availableAt) {
    const date = new Date(status.availableAt);
    return Number.isNaN(date.valueOf()) ? 'Release on hold' : 'On hold until ' + date.toLocaleDateString(undefined, { dateStyle: 'medium' });
  }
  if (status.download) return 'Update available';
  if (status.needsShell) return 'Requires a newer Fire desktop app.';
  return status.available ? 'Update available' : UP_TO_DATE;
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
  const settable = support(caps.preferences) && support(caps.control);
  // Every desktop app says which one it is and what is ready; the delay, the channel and the build need an app that sets them.
  const desktop = settable || (support(caps.versions) && support(caps.status));
  const [reached, setReached] = useState<boolean>();
  // Fire for iPad and iPhone: which build of the app is showing this page (every build says version 0.1.0)
  const [app] = useState(fireApp);
  useEffect(() => {
    const abort = new AbortController();
    if (desktop) {
      void Promise.all([readPreferences(), readStatus()]).then(([next, release]) => {
        if (!abort.signal.aborted) { setPrefs(next); setStatus(release); }
      }).catch(() => { if (!abort.signal.aborted) setNotice('Could not read Fire update settings.'); });
      if (!settable) void releasesAnswer(abort.signal).then(answer => { if (!abort.signal.aborted) setReached(answer); });
      window.addEventListener('fire:update.status', update);
    }
    function update(event: Event) {
      const value = (event as CustomEvent<ReleaseStatus>).detail;
      if (value && typeof value === 'object') setStatus(previous => ({ ...(previous?.download ? { download: previous.download } : {}), ...value }));
    }
    void fetch('/api/settings/updates/servers', { signal: abort.signal }).then(async response => {
      if (!response.ok) throw new Error('Could not read paired servers.');
      const body = await response.json() as { servers: PairedServer[] };
      if (!abort.signal.aborted) setServers(body.servers);
    }).catch(() => { if (!abort.signal.aborted) setNotice('Could not read paired servers.'); });
    return () => { abort.abort(); window.removeEventListener('fire:update.status', update); };
  }, [desktop, settable]);
  function request(label: string, trigger: HTMLElement, work: Pending['work'], detail?: string) {
    setPending({ label, trigger, work, detail });
  }
  async function readPreferences(): Promise<ReleasePreferences> {
    const [number, own] = await Promise.all([releaseNumber(), settable ? shell<ReleasePreferences>(caps.preferences)
      : shell<{ payload?: string }>(caps.versions).then(now => ({ version: now.payload }))]);
    return { ...own, version: number ?? own.version };
  }
  async function readStatus(): Promise<ReleaseStatus> {
    const now = await shell<ReleaseStatus>(caps.status);
    const download = settable || now.download || !window.fireShell ? now.download : await newerAppDownload(window.fireShell);
    return { ...now, ...(download ? { download } : {}) };
  }
  /** An app without update.control looks the way the rail's link has it look, and the link hears what it found. */
  async function look() {
    if (settable) return control('check');
    const answer = await releasesAnswer();
    setReached(answer);
    if (!answer) throw new Error('Update unavailable.');
    if (window.fireShell) await lookForUpdate(window.fireShell);
    window.dispatchEvent(new CustomEvent('fire:update.status', { detail: await readStatus() }));
  }
  async function releaseNotes() {
    if (settable) return control('releaseNotes');
    const number = await releaseNumber();
    await shell('openExternal', { url: number ? `${changelog}/tag/v${number}` : changelog });
  }
  async function save(fields: Record<string, unknown>) {
    await shell(caps.preferences, { ...fields, confirmed: true });
    const [saved, release] = await Promise.all([readPreferences(), readStatus()]);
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
  /** A button of a row here: only the user's own press counts, and most ask first. */
  const press = (verb: string, off: boolean, run: (trigger: HTMLButtonElement) => void, called?: string) =>
    ({ verb, called, off: busy || off, trusted: true, run: (event: { currentTarget: HTMLButtonElement }) => run(event.currentTarget) });
  const choose = (name: string, help: string, options: { value: string; label: string }[], value: string | undefined, label: string,
    fields: (value: string) => Record<string, unknown>): SettingRow => ({ kind: 'choice', name, help, options, value, off: busy || value === undefined,
      set: (next, event) => {
        if (event.nativeEvent.isTrusted && next !== value) request(label, event.currentTarget, () => save(fields(next)), options.find(option => option.value === next)?.label);
      } });
  const release = status?.release, short = release?.slice(0, 12);
  const fire: (SettingRow | false | '' | undefined)[] = [
    { kind: 'actions', name: `Version ${prefs?.version?.slice(0, 12) || '—'}`,
      help: status && !status.availableAt && (settable || reached !== undefined)
        // Offline, nobody can say it is up to date: the line keeps to what is known.
        ? (settable || reached || statusLine(status) !== UP_TO_DATE ? statusLine(status) : '')
        : 'Reading…', actions: [
        press('Check', false, trigger => request('Check for updates', trigger, look), 'Check for updates'),
        press('Release notes', false, trigger => request('Release notes', trigger, releaseNotes)),
      ] },
    settable && choose('Update delay', 'How long a release waits before Fire installs it.', delays, prefs && String(prefs.delayDays), 'Set update delay',
      value => ({ setting: 'delay', days: Number(value) })),
    status?.availableAt && { kind: 'actions', name: `Release ${short ?? ''}`, help: statusLine(status), actions: [
      !!release && press('Skip delay once', !status.releaseIdentity, trigger => request('Skip delay once', trigger,
        () => control('skipDelay', release, status.releaseIdentity), short)),
    ] },
    settable && choose('Release channel', 'Which releases Fire installs.', Object.entries(channels).map(([value, label]) => ({ value, label })), prefs?.channel,
      'Change release channel', channel => ({ setting: 'channel', channel })),
    settable && !!(staged || (release && !status?.availableAt)) && { kind: 'actions', name: 'Release build', help: (staged ?? release)?.slice(0, 12), actions: [
      !!ready && press(ready === 'page' ? 'Reload to update' : 'Restart to update', !staged || !status?.stagedIdentity,
        trigger => request(ready === 'page' ? 'Reload to update' : 'Restart to update', trigger, apply, staged?.slice(0, 12))),
      !ready && !!release && !status?.needsShell && !status?.shellRelease && press('Download', !status?.releaseIdentity,
        trigger => request('Download', trigger, () => control('download', release, status?.releaseIdentity), short)),
    ] },
  ];
  const managed = servers.filter(server => server.managed);
  const paired: SettingRow[] = [
    ...servers.map((server): SettingRow => {
      const row = statuses[server.id];
      return { kind: 'status', id: server.id, name: server.name, help: !server.managed ? 'Outside Fire’s control'
        : row?.outcome ? row.outcome.replaceAll('-', ' ').replace(/^./, letter => letter.toUpperCase()) : row ? 'Checked' : 'Unchecked',
        value: row?.activeVersion, code: true };
    }),
    { kind: 'actions', name: 'All paired servers', help: 'Check each server, or update the ones Fire manages.', actions: [
      press('Check', !managed.length, trigger => request('Check for server updates', trigger, () => checkServers(managed, false)), 'Check for server updates'),
      press('Update all', !updateable.length, trigger => request('Update all paired servers', trigger,
        () => checkServers(updateable, true), updateable.map(row => row.name).join(', ')), 'Update all paired servers'),
    ] },
  ];
  return <>
    <SettingsGroups groups={[
      desktop && { id: 'desktop', title: 'Fire updates', userOnly: true, rows: fire },
      !!app && { id: 'app', title: 'Fire updates', rows: [{ kind: 'status', name: 'Fire for iPad and iPhone',
        help: app.build ? `Build ${app.build}` : 'Build 5 or earlier' }] },
      servers.length > 0 && { title: 'Paired server updates', userOnly: true, rows: paired },
    ]} />
    {updating && <UpdatingLine />}
    {notice && <SettingsNote live>{notice}</SettingsNote>}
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
