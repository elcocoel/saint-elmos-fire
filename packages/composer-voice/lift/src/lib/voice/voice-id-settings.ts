// Lifted from: Saint Elmo Systems
// Mode: verbatim
// Modifications: none
import type { VoiceIdStatus } from './audio-session';

export type VoiceIdSettingsStatus = VoiceIdStatus & {
  enabled: boolean;
  threshold: number;
};

type FetchVoiceId = (
  input: string,
  init?: RequestInit,
) => Promise<Response>;

function normalizeVoiceIdStatus(value: unknown): VoiceIdSettingsStatus {
  if (!value || typeof value !== 'object') {
    throw new Error('Voice ID service returned an invalid status');
  }
  const row = value as Record<string, unknown>;
  if (
    typeof row.enrolled !== 'boolean'
    || typeof row.enabled !== 'boolean'
    || typeof row.active !== 'boolean'
    || typeof row.threshold !== 'number'
    || row.threshold < 0.37
    || row.threshold > 0.40
    || typeof row.encoder !== 'boolean'
    || typeof row.enrolling !== 'boolean'
  ) {
    throw new Error('Voice ID service returned an invalid status');
  }
  return {
    enrolled: row.enrolled,
    enabled: row.enabled,
    active: row.active,
    threshold: row.threshold,
    encoder: row.encoder,
    enrolling: row.enrolling,
    error: typeof row.error === 'string' ? row.error : undefined,
  };
}

async function readStatus(response: Response): Promise<VoiceIdSettingsStatus> {
  if (!response.ok) {
    throw new Error(`Voice ID service returned HTTP ${response.status}`);
  }
  return normalizeVoiceIdStatus(await response.json());
}

export async function loadVoiceIdStatus(
  fetchVoiceId: FetchVoiceId = fetch,
): Promise<VoiceIdSettingsStatus> {
  return readStatus(await fetchVoiceId('/api/voice-id'));
}

export async function setVoiceIdEnabled(
  enabled: boolean,
  fetchVoiceId: FetchVoiceId = fetch,
): Promise<VoiceIdSettingsStatus> {
  return readStatus(await fetchVoiceId('/api/voice-id', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ enabled }),
  }));
}

export async function setVoiceIdThreshold(
  threshold: number,
  fetchVoiceId: FetchVoiceId = fetch,
): Promise<VoiceIdSettingsStatus> {
  return readStatus(await fetchVoiceId('/api/voice-id', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ threshold }),
  }));
}
