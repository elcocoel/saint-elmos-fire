// Lifted from: Saint Elmo Systems
// Mode: verbatim
// Modifications: none
'use client';

/**
 * LEGACY COUNCIL compatibility binding.
 *
 * Each mounted meeting gets one small, meeting-scoped adapter. The adapter owns
 * only transport admission facts (barge gate, mute preference, observer
 * subscription); the application playback authority still owns every queue,
 * source, gain, order, dedupe key, and playback transition. Explicit teardown
 * clears only this meeting's retained compatibility queue.
 */
import {
  enqueueConversationAudio,
  grantFloorTo,
  isVoicing,
  setEndpointOutputMuted,
} from '../../shared/voice-web/floor-arbiter';
import {
  bargePlayback,
  releaseConversation,
  skipCurrent,
  subscribeReadingObservers,
  type SpeechIdentity,
} from '../../shared/voice-web/playback-authority';

const COUNCIL_CONVERSATION_PREFIX = 'legacy-council-room::';

function councilConversationKey(scope: string): string {
  return `${COUNCIL_CONVERSATION_PREFIX}${scope}`;
}

export type RoomObservers = {
  onReadingChange: (turnId: string | null) => void;
};

export type LegacyCouncilRoomAudio = {
  enqueue: (
    base64Data: string,
    turnId: string,
    speaker: string,
    identity?: SpeechIdentity,
  ) => Promise<boolean>;
  skip: () => void;
  isVoicing: () => boolean;
  barge: () => void;
  resume: () => void;
  setMuted: (muted: boolean) => void;
  dispose: () => void;
};

/** Bind one mounted Council meeting to the application playback authority. */
export function createLegacyCouncilRoomAudio(
  scope: string,
  observers: RoomObservers,
): LegacyCouncilRoomAudio {
  const conversationKey = councilConversationKey(scope);
  let bargeGateClosed = false;
  let roomMuted = false;
  let disposed = false;
  const unsubscribeReading = subscribeReadingObservers((observedKey, voicingId) => {
    if (observedKey === conversationKey && !disposed) {
      observers.onReadingChange(voicingId);
    }
  });

  return {
    async enqueue(base64Data, turnId, _speaker, identity) {
      if (disposed || bargeGateClosed) return false;
      setEndpointOutputMuted(conversationKey, roomMuted);
      // Council commits every spoken participant chunk into one meeting-wide
      // durable session, so sequence is the global room order and live/recovery
      // dedupe coordinate inside this meeting-scoped conversation key.
      const roomIdentity = identity
        ? {
            ...(identity.speechId ? { speechId: identity.speechId } : {}),
            ...(identity.turnId ? { turnId: identity.turnId } : {}),
            ...(typeof identity.sequence === 'number'
              ? { sequence: identity.sequence }
              : {}),
            ...(typeof identity.generation === 'number'
              ? { generation: identity.generation }
              : {}),
          }
        : undefined;
      return enqueueConversationAudio(
        conversationKey,
        base64Data,
        true,
        false,
        turnId,
        roomIdentity,
      );
    },

    skip() {
      if (!disposed) skipCurrent(conversationKey);
    },

    isVoicing() {
      return !disposed && isVoicing(conversationKey);
    },

    barge() {
      if (disposed) return;
      bargeGateClosed = true;
      bargePlayback(conversationKey);
    },

    resume() {
      if (disposed) return;
      bargeGateClosed = false;
      grantFloorTo(conversationKey);
    },

    setMuted(muted) {
      if (disposed) return;
      roomMuted = muted;
      setEndpointOutputMuted(conversationKey, muted);
    },

    dispose() {
      if (disposed) return;
      disposed = true;
      unsubscribeReading();
      setEndpointOutputMuted(conversationKey, false);
      releaseConversation(conversationKey);
    },
  };
}
