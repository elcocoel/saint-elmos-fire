// Lifted from: Saint Elmo Systems
// Mode: verbatim
// Modifications: none
import type { VoiceMode } from './audio-session';

export const VOICE_MODE_STORAGE_KEY = 'switchboard:voice-mode';

export type VoiceModeStorage = Pick<Storage, 'getItem' | 'setItem'>;

/** Read the persisted voice mode and rewrite the one legacy literal in place. */
export function loadVoiceModePreference(storage: VoiceModeStorage): VoiceMode {
  const stored = storage.getItem(VOICE_MODE_STORAGE_KEY);
  if (stored === 'walkie') {
    storage.setItem(VOICE_MODE_STORAGE_KEY, 'push-to-talk');
    return 'push-to-talk';
  }
  return stored === 'push-to-talk' || stored === 'dictation'
    ? stored
    : 'conversation';
}
