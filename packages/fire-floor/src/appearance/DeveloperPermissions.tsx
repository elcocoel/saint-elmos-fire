import { SettingsNote, SettingsPage, SettingsRefresh } from '@elmo/ui/settings/parts';
import { SettingsRows, type SettingRow } from '@elmo/ui/settings/described';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { ActionConfirm } from '@elmo/ui/ActionConfirm';
import { LocalNetworkConnectionTest } from './LocalNetworkConnectionTest';

const permissions = [
  { id: 'microphone', label: 'Microphone', action: 'Request' },
  { id: 'camera', label: 'Camera', action: 'Request' },
  { id: 'screen', label: 'Screen Recording', action: 'Open Settings' },
  { id: 'accessibility', label: 'Accessibility', action: 'Request' },
  { id: 'full-disk-access', label: 'Full Disk Access', action: 'Open Settings' },
  { id: 'automation', label: 'Automation', action: 'Trigger prompt' },
  { id: 'local-network', label: 'Local Network', action: 'Request Access' },
  { id: 'usb', label: 'USB Devices', action: 'Open Settings' },
  { id: 'bluetooth', label: 'Bluetooth', action: 'Open Settings' },
] as const;

const statusLabels = {
  granted: 'Granted', denied: 'Denied', notDetermined: 'Not requested', restricted: 'Restricted', unsupported: 'macOS only',
} as const;
type Permission = (typeof permissions)[number];
type Status = keyof typeof statusLabels | 'unknown';
type Statuses = Partial<Record<Permission['id'], Status>>;
type Change = { permission: Permission; label: string; trigger: HTMLElement; openSettings: boolean };

async function readShell(type: string, fields: Record<string, unknown> = {}): Promise<Statuses> {
  const reply: unknown = await window.fireShell?.send({ type, ...fields });
  if (!reply || typeof reply !== 'object') throw new Error('Fire desktop is required.');
  return reply as Statuses;
}

export default function DeveloperPermissions({ navigation, title }: { navigation: ReactNode; title: string }) {
  const host = window.fireShell;
  const available = host?.capabilities.includes('permissions.status') === true;
  const canRequest = host?.capabilities.includes('permissions.request') === true;
  const [statuses, setStatuses] = useState<Statuses>({});
  const [pending, setPending] = useState<Change>();
  const [requesting, setRequesting] = useState<Permission['id']>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const sequence = useRef(0);
  const requestingNative = useRef(false);

  const refresh = useCallback(async () => {
    if (requestingNative.current) return;
    const attempt = ++sequence.current;
    setLoading(true);
    try {
      const next = await readShell('permissions.status');
      if (attempt === sequence.current) { setStatuses(next); setError(''); }
    } catch {
      if (attempt === sequence.current) setError('Could not read permissions.');
    } finally {
      if (attempt === sequence.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!available) return;
    const read = () => void refresh();
    read();
    window.addEventListener('focus', read);
    return () => {
      sequence.current += 1;
      window.removeEventListener('focus', read);
    };
  }, [available, refresh]);

  async function request(change: Change) {
    const id = change.permission.id;
    requestingNative.current = true;
    const attempt = ++sequence.current;
    setLoading(false);
    setPending(undefined);
    setRequesting(id);
    setError('');
    try {
      const next = await readShell('permissions.request', { id, openSettings: change.openSettings, confirmed: true });
      if (attempt === sequence.current) setStatuses(next);
      else await refresh();
    } catch {
      setError('Could not request permission.');
    } finally {
      requestingNative.current = false;
      setRequesting(undefined);
      requestAnimationFrame(() => change.trigger.focus({ preventScroll: true }));
    }
  }

  return <SettingsPage title={title} navigation={navigation} titleId="fm-permissions-head" humanOnly card
    actions={available && <SettingsRefresh label="Refresh permissions" disabled={loading} onRefresh={() => void refresh()} />}>
    {!available && <SettingsNote>Available in Fire for macOS.</SettingsNote>}
    {error && <SettingsNote tone="error">{error}</SettingsNote>}
    {available && <SettingsRows rows={permissions.flatMap((permission): SettingRow[] => {
      const { id, label, action } = permission;
      const status = statuses[id];
      const blocked = !canRequest || requesting !== undefined || status === 'unsupported';
      const read = status && status !== 'unknown' ? statusLabels[status] : loading ? 'Reading…' : 'Managed by macOS';
      const inSystemSettings = action === 'Open Settings' || status === 'granted' || status === 'denied' || status === 'restricted';
      const actionLabel = inSystemSettings ? 'Open System Settings' : action;
      const ask = (openSettings: boolean, verb: string, shown = verb) => ({ verb: shown, off: blocked, trusted: true,
        run: (event: { currentTarget: HTMLButtonElement }) => setPending({ permission, label: verb, trigger: event.currentTarget, openSettings }) });
      return [
        { kind: 'actions', id, name: label, help: id === 'automation' && status && status !== 'unknown' ? `System Events ${read.toLowerCase()}` : read,
          actions: [ask(inSystemSettings, actionLabel, requesting === id ? 'Working…' : actionLabel),
            id === 'local-network' && !inSystemSettings && ask(true, 'Open System Settings')] },
        ...(id === 'local-network' ? [{ kind: 'own' as const, id: 'local-network-test', piece: <LocalNetworkConnectionTest /> }] : []),
      ];
    })} />}
      {pending && <ActionConfirm pending={{ action: { label: pending.label }, trigger: pending.trigger, cancelLabel: 'Cancel',
        question: pending.openSettings ? `Open settings for ${pending.permission.label}?` : `Request ${pending.permission.id === "automation" ? "System Events" : pending.permission.label} access?` }}
        destructive={false} onClose={() => setPending(undefined)} onConfirm={() => void request(pending)} />}
  </SettingsPage>;
}
