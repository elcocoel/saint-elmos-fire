// Lifted from: Saint Elmo Systems
// Mode: shim
// Modifications (was V):
//   1. Per-message Replay (Replay must play the message it sits under): the projection, Play and Skip are per assistant message, keyed by
//      `speechMessageKey` (the phrase's `messageId`, else its turn, which is Fire's key), through the authority's
//      `replayMessage` and `skipMessage`. Fire had one message per turn; an Orca turn can hold several, and the
//      control under the last one played the whole turn from its first phrase. The names (`speechPlaybackByTurn`,
//      `playbackForTurn`) are Fire's; their keys are message keys now.
//   2. Play and Resume wait for the user to finish (the authority's modification 10): a message waiting shows as
//      playing, so its Pause and Stop are there and end the wait.
'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import type { TurnPlaybackControl } from '@/shared/transcript-widgets';
import {
  ensureAudioContext,
  itemsForConversation,
  pausePlayback,
  resumePlayback,
  subscribePlaybackObservers,
} from '@/lib/voice/floor-arbiter';
import { replayMessage, skipMessage, speechMessageKey, waitingMessage } from '@/shared/voice-web/playback-authority';
import {
  messagePlaybackState,
  type MessagePlaybackProjection,
} from '@/lib/voice/message-playback';

/**
 * React's read-only binding to the one playback authority for one conversation.
 *
 * The authority owns the ledger, ordering, offsets and lifecycle. This hook owns
 * no playback state: its revision only tells React to re-read the authority's
 * per-turn projection after an item changes. Both one-to-one conversations and
 * group rooms use this exact binding.
 */
export function useMessageSpeechPlayback(conversationKey: string) {
  const [revision, setRevision] = useState(0);

  useEffect(
    () => subscribePlaybackObservers({
      onFloorChange: () => {},
      onQueueChange: () => {},
      onOutputTurnChange: () => {},
      onItemChange: (item) => {
        if (item.conversationKey === conversationKey) {
          setRevision((current) => current + 1);
        }
      },
    }),
    [conversationKey],
  );

  const speechPlaybackByTurn = useMemo(() => {
    void revision;
    const grouped = new Map<string, ReturnType<typeof itemsForConversation>>();
    for (const item of itemsForConversation(conversationKey)) {
      const messageKey = speechMessageKey(item.identity);
      if (!messageKey) continue;
      grouped.set(messageKey, [...(grouped.get(messageKey) ?? []), item]);
    }

    const projected: Record<string, MessagePlaybackProjection> = {};
    for (const [turnId, items] of grouped) {
      const state = messagePlaybackState(items);
      if (state) projected[turnId] = waitingMessage(conversationKey) === turnId ? { ...state, state: 'playing' } : state;
    }
    return projected;
  }, [conversationKey, revision]);

  const play = useCallback((turnId: string): boolean => {
    ensureAudioContext();
    return replayMessage(conversationKey, turnId);
  }, [conversationKey]);

  const pause = useCallback(() => pausePlayback(conversationKey), [conversationKey]);

  const resume = useCallback(() => {
    ensureAudioContext();
    resumePlayback(conversationKey);
  }, [conversationKey]);

  const skip = useCallback(
    (turnId: string): boolean => skipMessage(conversationKey, turnId),
    [conversationKey],
  );

  const playbackForTurn = useCallback((turnId: string): TurnPlaybackControl | null => {
    const playback = speechPlaybackByTurn[turnId];
    if (!playback) return null;
    return {
      ...playback,
      play: () => { void play(turnId); },
      pause,
      resume,
      skip: () => { void skip(turnId); },
    };
  }, [pause, play, resume, skip, speechPlaybackByTurn]);

  return {
    speechPlaybackByTurn,
    play,
    pause,
    resume,
    skip,
    playbackForTurn,
  };
}
