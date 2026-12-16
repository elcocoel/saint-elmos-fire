// Lifted from: Saint Elmo Systems
// Mode: verbatim
// Modifications: none
'use client';

/**
 * Door binding (ADR-0018 Highlander / ADR-0109): the implementation lives in
 * the one shared web VOICE package (`@saint-elmo/voice-web`), synced to
 * `src/shared/voice-web` by the canonical generator. This file re-binds it at
 * Fire's historical import path with explicit named exports (including this
 * door's historical names as aliases); there is no per-door copy.
 */
export {
  completeOutputTurn,
  dropAllFloor,
  dropFloorFor,
  endOutputTurn,
  enqueueConversationAudio,
  ensureAudioContext,
  grantFloorTo,
  isFloorHolder,
  isVoicing,
  setEndpointDucked,
  setEndpointOutputMuted,
  subscribeFloorObservers,
  subscribeReadingObservers,
} from '../../shared/voice-web/floor-arbiter';
// Fire's historical name for the attributed conversation enqueue.
export { enqueueConversationAudio as enqueueAudioForAgent } from '../../shared/voice-web/floor-arbiter';
export type {
  FloorObservers,
} from '../../shared/voice-web/floor-arbiter';

// THE playback authority itself, for the affordances the historical floor names
// cannot express: a per-message replay, an honest per-segment state, an explicit
// queue clear, and the focus resolver the scheduler asks at run time.
export {
  // A stop names its own reason. `dropFloorFor` says only "operator", which is
  // why a barge-in and a pressed control were one indistinguishable fact for
  // months; a facet that knows which it is says so (ADR-0127 §6).
  bargePlayback,
  stopPlayback,
  canPlayAudibly,
  clearQueue,
  itemFor,
  itemsForConversation,
  pausePlayback,
  replay,
  replayTurn,
  resumePlayback,
  setFocusedConversation,
  setFocusResolver,
  skipCurrent,
  skipTurn,
  subscribePlaybackObservers,
  type PlaybackObservers,
  type PlaybackState,
  type SpeechIdentity,
  type SpeechItem,
} from '../../shared/voice-web/playback-authority';
export {
  bindConversationSpeechTransport,
  bindSpeechTransport,
  recoverConversationSpeech,
  resetSpeechRecovery,
  speechCursor,
  type SpeechManifestEntry,
  type SpeechTransport,
} from '../../shared/voice-web/speech-recovery';

// LEGACY COUNCIL compatibility binding. Each mounted meeting gets one scoped
// adapter; the adapter retains no queue or playback lifecycle of its own.
export {
  createLegacyCouncilRoomAudio,
} from './legacy-council-room-audio';
export type {
  LegacyCouncilRoomAudio,
  RoomObservers,
} from './legacy-council-room-audio';
