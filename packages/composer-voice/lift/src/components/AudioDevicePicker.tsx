// Lifted from: Saint Elmo Systems
// Mode: verbatim-partial
// Modifications: Drop the AudioDevicePicker popup (nothing opens it); the device section stays. The microphone and playback rows lose their explanations (their values say it).
'use client';

import { SettingsCard, SettingsField } from './settings/SettingsPrimitives';

type AudioDeviceSettingsProps = {
  applyHint?: string;
};

/**
 * The reusable device section shared by the focused audio popup and the full
 * voice-settings organism. Fire does not shadow the operating system with a
 * second device preference: capture and playback use the system-managed route.
 */
export function AudioDeviceSettings({
  applyHint,
}: AudioDeviceSettingsProps) {
  return (
    <div className="voice-device-settings">
      <SettingsCard title="Microphone and playback" className="se-voice-settings-section">
        <SettingsField
          label="Microphone"
        >
          <span className="settings-popup-readonly-value">System-managed microphone</span>
        </SettingsField>
        <SettingsField
          label="Playback"
        >
          <span className="settings-popup-readonly-value">System-managed output</span>
        </SettingsField>
      </SettingsCard>
      {applyHint ? <p className="se-voice-settings-hint settings-popup-hint">{applyHint}</p> : null}
    </div>
  );
}

