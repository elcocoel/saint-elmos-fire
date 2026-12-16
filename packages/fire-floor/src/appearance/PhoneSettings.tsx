import { SettingsPage, SettingsRow } from '@elmo/ui/SettingsPage';
import { useState, type ReactNode } from 'react';
import { PhoneDeviceRows, PhonePairWindow, type PhoneState } from '@elmo/side-pane/PhonePair';
import '@elmo/side-pane/settings-form.css';
import './phone-settings.css';

// The phone door this build ships (fire_engine/phone_door.py) serves pairing and paired devices; it picks its own
// address and relay, and names the machine itself. The page offers what it serves.
export default function PhoneSettings({ navigation, state, area = 'all' }: { navigation?: ReactNode; state: PhoneState; area?: 'appearance' | 'connections' | 'all' }) {
  const [pairing, setPairing] = useState(false);
  if (area === 'appearance') return null;
  return <>
    <SettingsPage title="Phone" navigation={navigation} titleId="fm-phone-settings" humanOnly card>
      <SettingsRow label="Pair a phone" description="Scan a QR code with your phone to reach Fire on this machine.">
        <button type="button" className="fm-overlay-control fm-phone-generate"
          data-surface-human-only="" onClick={() => setPairing(true)}>Show QR code</button>
      </SettingsRow>
    </SettingsPage>
    <SettingsPage title="Paired devices" humanOnly card>
      {state.devices.length ? <PhoneDeviceRows devices={state.devices} /> : <p>No devices paired yet.</p>}
    </SettingsPage>
    {pairing && <PhonePairWindow onClose={() => setPairing(false)} />}
  </>;
}
