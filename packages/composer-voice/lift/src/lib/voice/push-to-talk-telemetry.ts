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
  recordPushToTalkEvent,
  setPushToTalkTelemetrySink,
} from '../../shared/voice-web/push-to-talk-telemetry';
export type {
  PushToTalkTelemetryDetail,
  PushToTalkTelemetryEvent,
  PushToTalkTelemetrySink,
} from '../../shared/voice-web/push-to-talk-telemetry';
