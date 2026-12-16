// Lifted from: Saint Elmo Systems
// Mode: verbatim
// Modifications: none
'use client';

import { useState, type ReactNode } from 'react';
import type { VoiceSettingsSectionProps } from './settings/VoiceSettingsSection';
import {
  VOICE_SETTINGS_SECTION,
  VoiceSettingsSection,
} from './settings/VoiceSettingsSection';
import { SettingsSectionProjection } from './settings/SettingsSectionProjection';

export type VoiceSettingsProps = VoiceSettingsSectionProps & {
  label?: ReactNode;
  className?: string;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
};

/** Dock trigger + projection mechanics only. Voice content belongs to Settings. */
export function VoiceSettings({
  label = 'Voice settings',
  className,
  open: controlledOpen,
  onOpenChange,
  ...sectionProps
}: VoiceSettingsProps) {
  const [internalOpen, setInternalOpen] = useState(false);
  const open = controlledOpen ?? internalOpen;
  const setOpen = (next: boolean) => {
    if (controlledOpen == null) setInternalOpen(next);
    onOpenChange?.(next);
  };

  return (
    <div className={className}>
      <button
        type="button"
        onClick={() => setOpen(!open)}
        title="Open voice settings"
        className="se-voice-settings-trigger"
      >
        {label}
      </button>
      {open ? (
        <SettingsSectionProjection
          surfaceId="voice-settings"
          title="Voice settings"
          section={VOICE_SETTINGS_SECTION}
          onDismiss={() => setOpen(false)}
          className="se-voice-settings-surface"
        >
          <VoiceSettingsSection {...sectionProps} />
        </SettingsSectionProjection>
      ) : null}
    </div>
  );
}
