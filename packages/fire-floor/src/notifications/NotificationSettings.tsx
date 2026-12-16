import { SettingsFoldLabel, SettingsPage, SettingsRow, SettingsSwitchRow } from '@elmo/ui/SettingsPage';
import { DisclosureSummary } from '@elmo/ui/DisclosureSummary';
import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import type { Home } from '@elmo/orca-client/homes';
import { canRequestNotifications, notificationPermission, type Notifications } from './useNotifications';
import { lines, notificationMachine, type Notice, type NotificationSettings as Settings, type Preset } from './rules';
import { ActionConfirm } from '@elmo/ui/ActionConfirm';
import { SettingsPicker } from '@elmo/side-pane/SettingsPicker';
import { VolumeSlider } from './VolumeSlider';
import { AwaySettings } from './AwaySettings';
import '@elmo/side-pane/settings-form.css';
import './notification-settings.css';

function Toggle({ label, description, checked, disabled, change }: {
  label: string; description?: ReactNode; checked: boolean; disabled?: boolean; change: () => void;
}) {
  return <SettingsSwitchRow label={label} description={description} checked={checked} disabled={disabled} onToggle={change} />;
}

type Machine = { id: string; label: string; aliases?: string[] };
const localMachine = { id: 'local', label: 'This machine' };
const machineOrder = (machine: Machine) => machine.id === 'local' ? 0 : machine.id.startsWith('runtime:') ? 1 : 2;

const presets: [Preset, string][] = [
  ['system', 'System default'], ['two-tone', 'Two-tone'], ['bong', 'Bong'], ['thump', 'Thump'], ['blip', 'Blip'],
  ['sonar', 'Sonar'], ['blop', 'Blop'], ['ding', 'Ding'], ['clack', 'Clack'], ['beep', 'Beep'],
];

export default function NotificationSettings({ notifications, homes, navigation }: {
  notifications: Notifications; homes: readonly Home[]; navigation: ReactNode;
}) {
  const { settings, loadError, update, upload, test, recent, address } = notifications;
  const [feedback, setFeedback] = useState('');
  const [permission, setPermission] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [draftVolume, setDraftVolume] = useState<number>();
  const [machines, setMachines] = useState<Machine[]>([localMachine]);
  const [backfill, setBackfill] = useState<readonly Notice[]>([]);
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(() => {
    try { return new Set(JSON.parse(sessionStorage.getItem('fire.notifications.dismissed') ?? '[]')); }
    catch { return new Set(); }
  });
  const [pending, setPending] = useState<{ trigger: HTMLElement; file?: File }>();
  const file = useRef<HTMLInputElement>(null);
  const soundControl = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let mounted = true;
    void notificationPermission().then(state => { if (mounted) setPermission(state?.permission); }).catch(() => {});
    return () => { mounted = false; };
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    async function read(path: string) {
      const response = await fetch(path, { signal: controller.signal });
      if (!response.ok) throw new Error('Could not read notifications.');
      return response.json();
    }
    void Promise.all([
      read('/api/world?kind=machine').catch(() => null),
      read('/api/notifications/machines').catch(() => null),
    ]).then(([world, paired]) => {
      if (controller.signal.aborted) return;
      const available = new Map<string, Machine>([[localMachine.id, localMachine]]);
      for (const row of Array.isArray(world?.entities) ? world.entities : []) {
        const id = row.ref?.id;
        const label = row.entity?.label;
        if (typeof id === 'string' && typeof label === 'string') available.set(id, { id, label });
      }
      for (const row of Array.isArray(paired?.machines) ? paired.machines : []) {
        if (typeof row.id !== 'string' || typeof row.label !== 'string') continue;
        const aliases = (Array.isArray(row.aliases) ? row.aliases : []).filter((alias: unknown): alias is string => typeof alias === 'string');
        const label = aliases.map(alias => available.get(alias)?.label).find(Boolean) ?? row.label;
        for (const alias of aliases) available.delete(alias);
        available.set(row.id, { id: row.id, label, aliases });
      }
      setMachines([...available.values()].sort((a, b) => machineOrder(a) - machineOrder(b)));
    });
    void read('/api/notifications/history').then(frame => {
      if (!controller.signal.aborted && Array.isArray(frame.notices)) setBackfill(frame.notices);
    }).catch(() => {});
    return () => controller.abort();
  }, []);

  async function run(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setFeedback('');
    try { await action(); }
    catch (error) { setFeedback(error instanceof Error ? error.message : 'Fire couldn’t update notifications.'); }
    finally { setBusy(false); }
  }

  function saveVolume() {
    if (draftVolume === undefined) return;
    const volume = draftVolume;
    setDraftVolume(undefined);
    if (volume !== settings?.volume) void run(() => update({ volume }));
  }

  type SwitchKey = { [K in keyof Settings]-?: Exclude<Settings[K], undefined> extends boolean ? K : never }[keyof Settings];
  const toggle = (key: SwitchKey, label: string, description?: string) => settings &&
    <Toggle label={label} description={description} checked={settings[key] === true}
      disabled={busy || (key !== 'enabled' && !settings.enabled)}
      change={() => void run(() => update({ [key]: !settings[key] }))} />;

  const feed = [...new Map([...backfill, ...recent].map(notice => [notice.id, notice])).values()].map(address)
    .sort((a, b) => b.at - a.at).filter(notice => !dismissed.has(notice.id) && (settings?.notifyHidden || !notice.hidden)).slice(0, 24);
  const savedHosts = Object.keys(settings?.hosts ?? {});
  const known = new Set(machines.flatMap(machine => [machine.id, ...(machine.aliases ?? [])]));
  const hostChoices = [...machines, ...savedHosts.filter(id => !known.has(id) && !known.has(notificationMachine(id)))
    .map(id => ({ id, label: id, aliases: [] }))].map(machine => {
      const ids = [...new Set([machine.id, ...(machine.aliases ?? []), ...savedHosts.filter(id => notificationMachine(id) === machine.id)])];
      return { ...machine, ids, checked: ids.every(id => settings?.hosts?.[id] !== false) };
    });
  const dismiss = (id: string) => {
    const next = new Set([...dismissed, id].slice(-128));
    setDismissed(next);
    try { sessionStorage.setItem('fire.notifications.dismissed', JSON.stringify([...next])); } catch { /* Optional. */ }
  };

  async function sendTest() {
    const outcome = await test();
    setFeedback(!outcome?.active ? 'Turn on a delivery channel to send a test.'
      : outcome.delivered ? 'macOS accepted the test notification.'
      : outcome.voice ? 'Fire played the test voice line.'
      : 'Test notification ran.');
  }

  const off = busy || !settings?.enabled;
  if (!settings) return <SettingsPage title="Notifications" titleId="fire-notification-heading" navigation={navigation} contentClass="fm-notification-settings">
    <p role="status">{loadError ? 'Fire couldn’t load its notification settings.' : 'Loading notifications…'}</p>
  </SettingsPage>;
  // Three sections, each one card: what Fire tells you about, how it tells you, and which apps may.
  return <>
    <SettingsPage title="Notifications" titleId="fire-notification-heading" navigation={navigation} contentClass="fm-notification-settings" humanOnly card>
      {toggle('enabled', 'Enable notifications')}
      {toggle('finished', 'Agent task complete', 'An agent finishes a turn.')}
      {toggle('needsInput', 'Agent needs input', 'An agent asks for approval or has a question.')}
      {toggle('error', 'Agent error', 'An agent runs into an error.')}
      {toggle('terminalBell', 'Terminal bell', 'A background terminal rings its bell.')}
      {toggle('notifyHidden', 'Notify about hidden workspaces', 'Also tell you about workspaces you have hidden.')}
      {toggle('suppressFocused', 'Suppress while focused', 'No banner, sound or voice while Fire is in front.')}
      {toggle('suppressInView', 'Suppress for chats in view', 'Nothing for a chat you are looking at.')}
      <details className="fm-notification-fold">
        <DisclosureSummary><SettingsFoldLabel label="Machines" description="Which machines’ agents can notify you here."
          value={`${hostChoices.filter(machine => machine.checked).length} of ${hostChoices.length}`} /></DisclosureSummary>
        {hostChoices.map(machine => <Toggle key={machine.id} label={machine.label}
          checked={machine.checked} disabled={off}
          change={() => void run(() => update({ hosts: Object.fromEntries(machine.ids.map(id => [id, !machine.checked])) }))} />)}
      </details>
      <details className="fm-notification-fold">
        <DisclosureSummary><SettingsFoldLabel label="Recent notifications" value={feed.length ? String(feed.length) : 'None'} /></DisclosureSummary>
        {!feed.length && <p>No notifications.</p>}
        {feed.map(notice => <SettingsRow key={notice.id} label={notice.message || notice.title || lines[notice.kind]} description={new Date(notice.at).toLocaleTimeString()}>
          <button type="button" className="fm-overlay-control" aria-label="Dismiss notification" onClick={() => dismiss(notice.id)}>Dismiss</button>
        </SettingsRow>)}
      </details>
    </SettingsPage>
    <SettingsPage title="How you’re notified" contentClass="fm-notification-settings" humanOnly card>
      {canRequestNotifications() && toggle('system', 'macOS notifications', permission === 'denied' ? 'Allow Fire in System Settings → Notifications.'
        : permission === 'notDetermined' ? 'Allow notifications during Fire Setup.'
        : 'A banner in the system’s notification center.')}
      {toggle('voice', 'Fire’s voice', 'Fire says what happened.')}
      {toggle('marks', 'Rail and tab marks', 'A mark on the chat’s tab and in the rail.')}
      {toggle('sound', 'Play notification sound')}
      {settings.enabled && settings.sound && <>
        <SettingsRow label="Notification sound">{() => <div className="fm-notification-sound" ref={soundControl}>
          <SettingsPicker label="Notification sound" editable={!busy && settings.enabled && settings.sound}
            display={presets.find(([value]) => value === settings.preset)?.[1] ?? settings.customSound?.name ?? 'System default'}
            options={[
              ...presets.map(([value, label]) => ({ label, checked: settings.preset === value,
                action: () => void run(() => update({ preset: value })) })),
              ...(settings.customSound ? [{ label: settings.customSound.name, checked: settings.preset === 'custom',
                action: () => void run(() => update({ preset: 'custom' })) }] : []),
              { label: settings.customSound ? 'Change custom file' : 'Choose custom file', checked: false, action: () => file.current?.click() },
            ]} /></div>}</SettingsRow>
        <SettingsRow label="Sound volume">
          <div className="fr-choices fm-notification-volume">
            <VolumeSlider value={draftVolume ?? settings.volume} disabled={busy || !settings.enabled || !settings.sound}
              change={setDraftVolume} commit={saveVolume} />
            <output>{draftVolume ?? settings.volume}%</output>
          </div>
        </SettingsRow>
      </>}
      <SettingsRow label="Test notification" description={feedback || 'Send one through every channel that is on.'}>
        <button type="button" className="fm-overlay-control" disabled={off}
          onClick={event => { if (event.nativeEvent.isTrusted) setPending({ trigger: event.currentTarget }); }}>Send</button>
      </SettingsRow>
      <input ref={file} type="file" accept="audio/mpeg,audio/wav,audio/mp4,audio/ogg,audio/aiff,.aif,.aiff,.wav,.m4a,.mp3,.ogg"
        hidden onChange={event => {
          const selected = event.target.files?.[0];
          event.target.value = '';
          const trigger = soundControl.current?.querySelector('button');
          if (selected && trigger) setPending({ file: selected, trigger });
        }} />
    </SettingsPage>
    <AwaySettings notifications={notifications} />
    {homes.length > 0 && <SettingsPage title="Connected apps" contentClass="fm-notification-settings" humanOnly card
      description={<p>Which apps’ agents can notify you.</p>}>
      {homes.map(home => <Toggle key={home.id} label={home.name} checked={settings.apps[home.id] !== false}
        disabled={off} change={() => void run(() => update({ apps: { [home.id]: settings.apps[home.id] === false } }))} />)}
    </SettingsPage>}
      {pending && <ActionConfirm pending={{ action: { label: pending.file ? 'Use sound' : 'Send test notification' },
        title: pending.file?.name, trigger: pending.trigger, cancelLabel: 'Cancel' }} destructive={false}
        onClose={() => setPending(undefined)} onConfirm={(event?: MouseEvent<HTMLButtonElement>) => {
          if (!event?.nativeEvent.isTrusted) return;
          const selected = pending.file;
          pending.trigger.focus({ preventScroll: true });
          setPending(undefined);
          void run(selected ? () => upload(selected) : sendTest);
        }} />}
  </>;
}
