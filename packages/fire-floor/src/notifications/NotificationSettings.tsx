import { SettingsNote, SettingsPage } from '@elmo/ui/settings/parts';
import { SettingsGroups, type SettingRow } from '@elmo/ui/settings/described';
import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import type { Home } from '@elmo/orca-client/homes';
import { canRequestNotifications, notificationPermission, type Notifications } from './useNotifications';
import { lines, notificationMachine, type Notice, type NotificationSettings as Settings, type Preset } from './rules';
import { ActionConfirm } from '@elmo/ui/ActionConfirm';
import { AwaySettings } from './AwaySettings';

type Machine = { id: string; label: string; aliases?: string[] };
const localMachine = { id: 'local', label: 'This machine' };
const machineOrder = (machine: Machine) => machine.id === 'local' ? 0 : machine.id.startsWith('runtime:') ? 1 : 2;

const presets: [Preset, string][] = [
  ['system', 'System default'], ['two-tone', 'Two-tone'], ['bong', 'Bong'], ['thump', 'Thump'], ['blip', 'Blip'],
  ['sonar', 'Sonar'], ['blop', 'Blop'], ['ding', 'Ding'], ['clack', 'Clack'], ['beep', 'Beep'],
];

export default function NotificationSettings({ notifications, homes }: {
  notifications: Notifications; homes: readonly Home[]; navigation?: ReactNode;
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
  useEffect(() => {
    let mounted = true;
    void notificationPermission().then(state => { if (mounted) setPermission(state?.permission); }).catch(() => {});
    return () => { mounted = false; };
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    async function read(path: string) {
      const response = await fetch(path, { signal: controller.signal });
      if (!response.ok) throw new Error('Notifications didn’t load');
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
    catch (error) { setFeedback(error instanceof Error ? error.message : 'Not saved'); }
    finally { setBusy(false); }
  }

  function saveVolume() {
    if (draftVolume === undefined) return;
    const volume = draftVolume;
    setDraftVolume(undefined);
    if (volume !== settings?.volume) void run(() => update({ volume }));
  }

  type SwitchKey = { [K in keyof Settings]-?: Exclude<Settings[K], undefined> extends boolean ? K : never }[keyof Settings];
  const toggle = (key: SwitchKey, name: string, help?: string): Extract<SettingRow, { kind: 'switch' }> => ({ kind: 'switch', name, help, on: settings?.[key] === true,
    off: busy || (key !== 'enabled' && !settings?.enabled), set: on => void run(() => update({ [key]: on })) });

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
    setFeedback(!outcome?.active ? 'Turn one on first'
      : outcome.delivered ? 'Sent'
      : outcome.voice ? 'Sent'
      : 'Sent');
  }

  const off = busy || !settings?.enabled;
  if (!settings) return <SettingsPage title="Notifications" titleId="fire-notification-heading">
    <SettingsNote live>{loadError ? 'Settings didn’t load' : 'Loading notifications…'}</SettingsNote>
  </SettingsPage>;
  const custom = settings.customSound;
  const system = toggle('system', 'System notifications', permission === 'denied' ? 'Allow it in System Settings → Notifications'
    : 'A banner in the system’s notification center.');
  // Three sections, each one card: what Fire tells you about, how it tells you, and which apps may.
  return <>
    <SettingsGroups groups={[
      { title: 'Notifications', userOnly: true, rows: [
        toggle('enabled', 'Enable notifications'),
        toggle('finished', 'Agent task complete', 'An agent finishes a turn.'),
        toggle('needsInput', 'Agent needs input', 'An agent asks for approval or has a question.'),
        toggle('error', 'Agent error', 'An agent runs into an error.'),
        toggle('terminalBell', 'Terminal bell', 'A background terminal rings its bell.'),
        toggle('notifyHidden', 'Notify about hidden workspaces', 'Also tell you about workspaces you have hidden.'),
        toggle('suppressFocused', 'Suppress while focused', 'No banner, sound or voice while Fire is in front.'),
        toggle('suppressInView', 'Suppress for chats in view', 'Nothing for a chat you are looking at.'),
        { kind: 'fold', name: 'Machines',
          value: `${hostChoices.filter(machine => machine.checked).length} of ${hostChoices.length}`,
          rows: hostChoices.map((machine): SettingRow => ({ kind: 'switch', id: machine.id, name: machine.label, on: machine.checked, off,
            set: on => void run(() => update({ hosts: Object.fromEntries(machine.ids.map(id => [id, on])) })) })) },
        { kind: 'fold', name: 'Recent notifications', value: feed.length ? String(feed.length) : 'None', rows: feed.length
          ? feed.map((notice): SettingRow => ({ kind: 'action', id: notice.id, name: notice.message || notice.title || lines[notice.kind],
            help: new Date(notice.at).toLocaleTimeString(), verb: 'Dismiss', called: 'Dismiss notification', run: () => dismiss(notice.id) }))
          : [{ kind: 'own', id: 'none', piece: <SettingsNote>No notifications</SettingsNote> }] },
      ] },
      { title: 'How you’re notified', userOnly: true, rows: [
        // On only once the system may show them: until then the switch is what asks, as setup's button does.
        canRequestNotifications() && { ...system, on: system.on && permission === 'allowed', set: (on: boolean, event: MouseEvent<HTMLButtonElement>) => {
          if (on && permission !== 'allowed') {
            if (!event.nativeEvent.isTrusted) return;
            void notificationPermission(true).then(state => setPermission(state?.permission)).catch(() => {});
            if (settings.system) return;
          }
          system.set(on, event);
        } },
        toggle('voice', 'Fire’s voice', 'Fire says what happened.'),
        toggle('marks', 'Rail and tab marks', 'A mark on the chat’s tab and in the rail.'),
        toggle('sound', 'Play notification sound'),
        settings.enabled && settings.sound && { kind: 'picker', id: 'sound-file', name: 'Notification sound', value: settings.preset, off: busy,
          shown: custom?.name ?? 'System default', options: [
            ...presets.map(([value, label]) => ({ value: value as string, label })),
            ...(custom ? [{ value: 'custom', label: custom.name }] : []),
            { value: 'choose', label: custom ? 'Change custom file' : 'Choose custom file' },
          ], set: value => { if (value === 'choose') file.current?.click(); else void run(() => update({ preset: value as Settings['preset'] })); } },
        settings.enabled && settings.sound && { kind: 'range', name: 'Sound volume', value: draftVolume ?? settings.volume, min: 0, max: 100,
          text: `${draftVolume ?? settings.volume}%`, off: busy, set: setDraftVolume, done: saveVolume },
        { kind: 'action', name: 'Test notification', help: feedback || undefined, verb: 'Send', off, trusted: true,
          run: event => setPending({ trigger: event.currentTarget }) },
      ] },
    ]} />
      <input ref={file} type="file" data-surface-human-only="" accept="audio/mpeg,audio/wav,audio/mp4,audio/ogg,audio/aiff,.aif,.aiff,.wav,.m4a,.mp3,.ogg"
        hidden onChange={event => {
          const selected = event.target.files?.[0];
          event.target.value = '';
          const trigger = document.querySelector<HTMLElement>('[data-setting="sound-file"] button');
          if (selected && trigger) setPending({ file: selected, trigger });
        }} />
    <AwaySettings notifications={notifications} />
    <SettingsGroups groups={[{ title: 'Connected apps', userOnly: true,
      rows: homes.map((home): SettingRow => ({ kind: 'switch', id: home.id, name: home.name, on: settings.apps[home.id] !== false, off,
        set: on => void run(() => update({ apps: { [home.id]: on } })) })) }]} />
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
