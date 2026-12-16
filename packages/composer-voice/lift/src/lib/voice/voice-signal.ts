// Lifted from: Saint Elmo Systems
// Mode: verbatim
// Modifications: none
'use client';

/**
 * Door binding (ADR-0018 Highlander / ADR-0109): the implementation lives in
 * the one shared web VOICE package (`@saint-elmo/voice-web`), synced to
 * `src/shared/voice-web` by the canonical generator. This file re-binds it at
 * Fire's historical import path with explicit named exports; there is no
 * per-door copy.
 */
export {
  INACTIVE_VOICE_ID_GATE_PORT,
  INACTIVE_VOICE_ID_GATE_SNAPSHOT,
  INACTIVE_VOICE_SIGNAL_PORT,
  INACTIVE_VOICE_SIGNAL_SNAPSHOT,
  VOICE_SIGNAL_TRAIL_LENGTH,
  createVoiceIdGateSignal,
  createVoiceSignalMeter,
} from '../../shared/voice-web/voice-signal';
export type {
  VoiceIdGatePort,
  VoiceIdGateReading,
  VoiceIdGateSignal,
  VoiceIdGateSnapshot,
  VoiceSignalMeter,
  VoiceSignalPort,
  VoiceSignalSnapshot,
} from '../../shared/voice-web/voice-signal';
