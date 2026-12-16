/**
 * @saint-elmo/voice-web — the one shared VOICE capability for the web family
 * (ADR-0018 Highlander applied to the web substrate; ADR-0109).
 *
 * React-free, UI-free, door-free. Doors bind these modules; they never copy
 * them.
 */

export * from "./conversation-runtime";
export * from "./selection-authority";
export * from "./conversation-session";
export * from "./conversation-voice-controls";
export * from "./wire-capabilities";
export * from "./destinations/transcribe-ws";
export * from "./mic-bus";
export * from "./mic-route-authority";
// THE playback authority, and the durable half of the fast path.
export * from "./playback-authority";
export * from "./speech-recovery";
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
} from "./floor-arbiter";
export * from "./voice-signal";
export * from "./voice-dispatch-authority";
export * from "./voice-mode-authority";
export * from "./voice-protocol";
export * from "./incarnation-memory";
export * from "./voice-auth";
export * from "./credential-refresh";
export * from "./tab-audio-authority";
export * from "./audio-devices";
export * from "./push-to-talk-telemetry";
export * from "./connection-measurements";
export * from "./capture-utils";
export * from "./wire";
export * from "./ports";
export * from "./errors";
