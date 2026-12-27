// Lifted from: Saint Elmo Systems
// Mode: verbatim-partial
// Modifications: Voice ID's row in a word or two: the switch and the button say the state, a description only why it
//   can't be used; the strictness explanation dropped; with nothing recorded the switch reads Off, and a voice just
//   recorded and proven reads On.
'use client';

import { useEffect, useState } from 'react';
import type { RenderedSection } from '@/lib/domain/settings';
import type { SpeechPipeline, VoiceIdStatus, VoiceMode } from '@/lib/voice/audio-session';
import {
  useSpeechPipelineCatalog,
  type SpeechPipelineCatalogState,
} from '@/lib/voice/speech-pipeline-catalog';
import {
  loadVoiceIdStatus,
  setVoiceIdEnabled,
  setVoiceIdThreshold,
  type VoiceIdSettingsStatus,
} from '@/lib/voice/voice-id-settings';
import { SemanticIcon } from '@/shared/control-dock-widgets';
import { ConnectorToggle } from '@/shared/web-ui';
import { AudioDeviceSettings } from '../AudioDevicePicker';
import { SettingsCard, SettingsField } from './SettingsPrimitives';
import { VoiceEnrollmentDialog } from './VoiceEnrollmentDialog';

export const VOICE_SETTINGS_SECTION: RenderedSection = {
  key: 'voice',
  id: 'fire-settings-voice',
  title: 'Voice',
  headerCopy: 'Set up Voice ID, choose how speech becomes a turn, and review system-managed audio.',
  icon: 'waveform.path.ecg',
  cards: [],
};

export const voiceModePresentation: Record<
  VoiceMode,
  { label: string; description: string; icon: 'microphone' | 'push-to-talk' | 'dictation' }
> = {
  conversation: {
    label: 'Conversation',
    description: 'Just talk. Fire sends when you finish speaking.',
    icon: 'microphone',
  },
  'push-to-talk': {
    label: 'Push to talk',
    description: 'Hold the wheel while you speak. Release it to send.',
    icon: 'push-to-talk',
  },
  dictation: {
    label: 'Dictation',
    description: 'Speech becomes editable text. Send it when it is ready.',
    icon: 'dictation',
  },
};

export type VoiceSettingsSectionProps = {
  voiceEndpoint: string | null;
  voiceSupported: boolean;
  isListening: boolean;
  voiceMode: VoiceMode;
  /** Absent where the surface has only one wired mode — a room today. */
  onVoiceModeChange?: (mode: VoiceMode) => void;
  /** Absent where the surface does not choose a pipeline — a room's mic is
   *  transcribe-only and picks none, so the selector is not drawn at all. */
  speechPipeline?: SpeechPipeline;
  onSpeechPipelineChange?: (pipeline: SpeechPipeline) => void;
  voiceIdStatus: VoiceIdStatus | null;
  onPrepareEnrollment: () => void;
};

export type VoiceSettingsBinding = Readonly<{
  catalog: SpeechPipelineCatalogState;
  loadVoiceIdStatus: typeof loadVoiceIdStatus;
  setVoiceIdEnabled: typeof setVoiceIdEnabled;
  setVoiceIdThreshold: typeof setVoiceIdThreshold;
}>;

export function VoiceModeGlyph({ mode }: { mode: VoiceMode }) {
  return <SemanticIcon name={voiceModePresentation[mode].icon} />;
}

/** The one Voice settings body. Full Settings and the dock only project it. */
export function VoiceSettingsSection(props: VoiceSettingsSectionProps) {
  const catalog = useSpeechPipelineCatalog();
  return (
    <VoiceSettingsSectionPresenter
      {...props}
      binding={{ catalog, loadVoiceIdStatus, setVoiceIdEnabled, setVoiceIdThreshold }}
    />
  );
}

/** Production Voice composition over an injected live or deterministic authority binding. */
export function VoiceSettingsSectionPresenter({
  voiceEndpoint,
  voiceSupported,
  voiceMode,
  onVoiceModeChange,
  speechPipeline,
  onSpeechPipelineChange,
  voiceIdStatus,
  onPrepareEnrollment,
  binding,
}: VoiceSettingsSectionProps & { binding: VoiceSettingsBinding }) {
  const [enrollmentOpen, setEnrollmentOpen] = useState(false);
  const [knownVoiceIdStatus, setKnownVoiceIdStatus] = useState<VoiceIdSettingsStatus | null>(
    voiceIdStatus
      ? { ...voiceIdStatus, enabled: voiceIdStatus.active, threshold: 0.4 }
      : null,
  );
  const [voiceIdBusy, setVoiceIdBusy] = useState(false);
  const [voiceIdError, setVoiceIdError] = useState<string | null>(null);
  const [thresholdDraft, setThresholdDraft] = useState(0.4);

  useEffect(() => {
    if (voiceIdStatus) {
      setKnownVoiceIdStatus((current) => ({
        ...voiceIdStatus,
        enabled: current?.enabled ?? voiceIdStatus.active,
        threshold: current?.threshold ?? 0.4,
      }));
    }
  }, [voiceIdStatus]);

  useEffect(() => {
    if (!voiceSupported || voiceEndpoint === null) return;
    let active = true;
    setVoiceIdError(null);
    void binding.loadVoiceIdStatus()
      .then((status) => {
        if (active) setKnownVoiceIdStatus(status);
      })
      .catch((error: unknown) => {
        if (active) {
          console.warn('[voice-id]', error);
          setVoiceIdError('Didn’t load');
        }
      });
    return () => { active = false; };
  }, [binding.loadVoiceIdStatus, voiceEndpoint, voiceSupported]);

  useEffect(() => {
    setThresholdDraft(knownVoiceIdStatus?.threshold ?? 0.4);
  }, [knownVoiceIdStatus?.threshold]);

  const toggleVoiceId = async (next: boolean) => {
    setVoiceIdBusy(true);
    setVoiceIdError(null);
    try {
      // A live voice box owns its gate for the socket lifetime. Close it before
      // changing the durable posture so the next box opens on the new truth.
      onPrepareEnrollment();
      setKnownVoiceIdStatus(await binding.setVoiceIdEnabled(next));
    } catch (error) {
      console.warn('[voice-id]', error);
      setVoiceIdError('Didn’t save');
    } finally {
      setVoiceIdBusy(false);
    }
  };

  const setThreshold = async (next: number) => {
    setVoiceIdBusy(true);
    setVoiceIdError(null);
    try {
      onPrepareEnrollment();
      setKnownVoiceIdStatus(await binding.setVoiceIdThreshold(next));
    } catch (error) {
      console.warn('[voice-id]', error);
      setVoiceIdError('Didn’t save');
    } finally {
      setVoiceIdBusy(false);
    }
  };

  const openEnrollment = () => {
    onPrepareEnrollment();
    setEnrollmentOpen(true);
  };

  return (
    <>
      <div className="voice-settings-card-stack">
        <VoiceIdentitySettings
          available={voiceSupported && voiceEndpoint !== null}
          status={knownVoiceIdStatus}
          busy={voiceIdBusy}
          error={voiceIdError}
          onToggle={toggleVoiceId}
          showThreshold={speechPipeline === 'nemotron_pvad_candidate'}
          threshold={thresholdDraft}
          onThresholdChange={setThresholdDraft}
          onThresholdCommit={setThreshold}
          onOpen={openEnrollment}
        />
        {onVoiceModeChange ? (
          <VoiceModeSettings voiceMode={voiceMode} onVoiceModeChange={onVoiceModeChange} />
        ) : null}
        {speechPipeline && onSpeechPipelineChange ? (
          <SpeechPipelineSettings
            catalog={binding.catalog}
            speechPipeline={speechPipeline}
            onSpeechPipelineChange={onSpeechPipelineChange}
          />
        ) : null}
        <AudioDeviceSettings />
      </div>
      {enrollmentOpen && voiceEndpoint ? (
        <VoiceEnrollmentDialog
          endpoint={voiceEndpoint}
          onStatusChange={(status) => setKnownVoiceIdStatus((current) => ({
            ...status,
            enabled: status.setup === 'done' || (current?.enabled ?? status.active),
            threshold: current?.threshold ?? 0.4,
          }))}
          onDismiss={() => setEnrollmentOpen(false)}
        />
      ) : null}
    </>
  );
}

function SpeechPipelineSettings({
  catalog,
  speechPipeline,
  onSpeechPipelineChange,
}: {
  speechPipeline: SpeechPipeline;
  onSpeechPipelineChange: (pipeline: SpeechPipeline) => void;
  catalog: SpeechPipelineCatalogState;
}) {
  const {
    pipelines: speechPipelines,
    error: catalogError,
    loading: catalogLoading,
    retry: retryCatalog,
  } = catalog;
  // The pipeline is selectable live: changing it mid-session reconnects the
  // open voice socket on the new speech boundary (useSwitchBoardVM), exactly
  // like switching voice MODE — so it is never gated on isListening.
  return (
    <SettingsCard title="Speech pipeline" className="se-voice-settings-section">
      {catalogLoading ? <p aria-live="polite">Loading speech pipelines…</p> : null}
      {catalogError ? (
        <div role="alert">
          <strong>Speech pipeline catalog unavailable</strong>
          <small>{catalogError}</small>
          <button type="button" onClick={retryCatalog}>Retry</button>
        </div>
      ) : null}
      {speechPipelines.map((presentation) => {
        const pipeline = presentation.id;
        return (
          <button
            key={pipeline}
            type="button"
            aria-pressed={speechPipeline === pipeline}
            onClick={() => onSpeechPipelineChange(pipeline)}
          >
            <span className="se-voice-settings-mode-icon" aria-hidden="true" />
            <span className="se-voice-settings-mode-copy">
              <strong>{presentation.label}</strong>
              <small>{presentation.description}</small>
            </span>
          </button>
        );
      })}
    </SettingsCard>
  );
}

function VoiceModeSettings({
  voiceMode,
  onVoiceModeChange,
}: { voiceMode: VoiceMode; onVoiceModeChange: (mode: VoiceMode) => void }) {
  return (
    <SettingsCard title="How you speak" className="se-voice-settings-section">
      {(Object.keys(voiceModePresentation) as VoiceMode[]).map((mode) => {
        const presentation = voiceModePresentation[mode];
        return (
          <button
            key={mode}
            type="button"
            aria-pressed={voiceMode === mode}
            onClick={() => onVoiceModeChange(mode)}
          >
            <span className="se-voice-settings-mode-icon" aria-hidden="true">
              <VoiceModeGlyph mode={mode} />
            </span>
            <span className="se-voice-settings-mode-copy">
              <strong>{presentation.label}</strong>
              <small>{presentation.description}</small>
            </span>
          </button>
        );
      })}
    </SettingsCard>
  );
}

function VoiceIdentitySettings({
  available,
  status,
  busy,
  error,
  onToggle,
  showThreshold,
  threshold,
  onThresholdChange,
  onThresholdCommit,
  onOpen,
}: {
  available: boolean;
  status: VoiceIdSettingsStatus | null;
  busy: boolean;
  error: string | null;
  onToggle: (next: boolean) => void;
  showThreshold: boolean;
  threshold: number;
  onThresholdChange: (next: number) => void;
  onThresholdCommit: (next: number) => void;
  onOpen: () => void;
}) {
  const unavailable = status?.encoder === false;
  const enrolled = status?.enrolled === true;
  const on = enrolled && status.enabled;
  const description = !available
    ? 'Voice unavailable'
    : unavailable
      ? 'Not available here'
      : undefined;

  return (
    <SettingsCard title="Voice ID" className="se-voice-settings-section se-voice-id-settings">
      <SettingsField label="Voice ID" description={description}>
        <ConnectorToggle
          on={on}
          disabled={!available || !enrolled || busy}
          ariaLabel={busy ? 'Saving Voice ID setting' : on ? 'Turn Voice ID off' : 'Turn Voice ID on'}
          onToggle={onToggle}
        />
      </SettingsField>
      {showThreshold ? (
        <SettingsField
          label="Strictness"
        >
          <input
            type="range"
            min={0.37}
            max={0.4}
            step={0.01}
            value={threshold}
            disabled={!available || !enrolled || busy}
            aria-label="Voice ID strictness"
            onChange={(event) => onThresholdChange(Number(event.currentTarget.value))}
            onPointerUp={(event) => onThresholdCommit(Number(event.currentTarget.value))}
            onKeyUp={(event) => {
              if (event.key.startsWith('Arrow')) {
                onThresholdCommit(Number(event.currentTarget.value));
              }
            }}
          />
          <output>{threshold.toFixed(2)}</output>
        </SettingsField>
      ) : null}
      {error ? <p role="alert" className="settings-popup-state settings-popup-state--error">{error}</p> : null}
      <SettingsField label="Your voice">
        <button
          type="button"
          disabled={!available || unavailable}
          onClick={onOpen}
          aria-label={enrolled ? 'Manage Voice ID' : 'Set up Voice ID'}
          className="settings-popup-action settings-popup-action--primary"
        >
          {enrolled ? 'Manage' : 'Set up'}
        </button>
      </SettingsField>
    </SettingsCard>
  );
}
