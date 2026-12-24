import { useState, type ReactNode } from 'react';
import { DeviceMobile } from '@phosphor-icons/react';
import { SettingsNote } from '@elmo/ui/settings/parts';
import { SettingsGroups, type SettingRow } from '@elmo/ui/settings/described';
import { phoneOnline, PhonePairWindow, useRemovePhone, type PhoneState } from '@elmo/side-pane/PhonePair';

// The phone door this build ships (fire_engine/phone_door.py) serves pairing and paired devices; it picks its own
// address and relay, and names the machine itself. The page offers what it serves.
export default function PhoneSettings({ state, area = 'all' }: { navigation?: ReactNode; state: PhoneState; area?: 'appearance' | 'connections' | 'all' }) {
  const [pairing, setPairing] = useState(false);
  const { remove, busy, error } = useRemovePhone();
  if (area === 'appearance') return null;
  return <>
    <SettingsGroups groups={[
      { title: 'Phone', userOnly: true, rows: [{ kind: 'action', id: 'pair-phone', name: 'Pair a phone', help: 'Scan a QR code with your phone to reach Fire on this machine.',
        verb: 'Show QR code', userOnly: true, run: () => setPairing(true) }] },
      { title: 'Paired devices', userOnly: true, rows: [
        !!error && { kind: 'own', id: 'error', piece: <SettingsNote tone="error">{error}</SettingsNote> },
        !state.devices.length && { kind: 'own', id: 'none', piece: <SettingsNote>No devices paired yet.</SettingsNote> },
        ...state.devices.map((device): SettingRow => ({ kind: 'action', id: device.id, name: device.name, help: phoneOnline(device), lead: <DeviceMobile aria-hidden />,
          userOnly: true, off: busy, verb: 'Remove', called: `Remove ${device.name}`, run: () => void remove(device) })),
      ] },
    ]} />
    {pairing && <PhonePairWindow onClose={() => setPairing(false)} />}
  </>;
}
