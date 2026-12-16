/**
 * @saint-elmo/voice-web — the one shared VOICE capability for the web family
 * (ADR-0018 Highlander applied to the web substrate; ADR-0109).
 *
 * React-free, UI-free, door-free. Doors bind these modules; they never copy
 * them.
 */

export * from './conversation-runtime.ts';
export * from './selection-authority.ts';
export * from './conversation-session.ts';
export * from './conversation-voice-controls.ts';
export * from './wire-capabilities.ts';
export * from './destinations/transcribe-ws.ts';
export * from './mic-bus.ts';
export * from './mic-route-authority.ts';
// THE playback authority, and the durable half of the fast path.
export * from './playback-authority.ts';
export * from './speech-recovery.ts';
// `floor-arbiter` is a BINDING over the authority at the door's historical
// import path, so the barrel re-exports only the names it adds. Re-exporting its
// pass-throughs too would put two spellings of one function on the package
// surface, which is how a "second authority" starts.
export {
  clearConversationSpeech,
  dropAllFloor,
  dropFloorFor,
  enqueueConversationAudio,
  grantFloorTo,
  rescheduleFloor,
  subscribeFloorObservers,
  type FloorObservers,
} from './floor-arbiter.ts';
export * from './voice-signal.ts';
export * from './voice-dispatch-authority.ts';
export * from './voice-mode-authority.ts';
export * from './voice-protocol.ts';
export * from './incarnation-memory.ts';
export * from './voice-auth.ts';
export * from './credential-refresh.ts';
export * from './tab-audio-authority.ts';
export * from './audio-devices.ts';
export * from './push-to-talk-telemetry.ts';
export * from './connection-measurements.ts';
export * from './capture-utils.ts';
export * from './wire.ts';
export * from './ports.ts';
export * from './errors.ts';
