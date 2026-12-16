'use client';

/**
 * Floor arbiter — the door-facing NAME for the one playback authority.
 *
 * This file used to hold its own queues, its own floor pointer, its own output
 * generations and its own scheduling rule. It holds none of them now: the
 * implementation is {@link ./playback-authority.ts}, and everything below is a
 * binding at the historical import path (ADR-0018 Highlander / shared-code law
 * — every binding surface already uses these names, so replacing the module
 * wholesale would have been the "port it per door" mistake, and writing a
 * second coordinator beside it would have been worse).
 *
 * Two behaviours changed, deliberately, and both are the point of the change:
 *
 * 1. `dropFloorFor` no longer DESTROYS the queue. It stops the sound and leaves
 *    every affected segment in the ledger as `stopped` — still replayable, its
 *    durable artifact untouched. Stop must be able to end a noise without
 *    ending a reply.
 * 2. Freeing the floor re-schedules. The old `playNextFloorChunk` set the floor
 *    to null on drain and called nothing, so a conversation whose audio was
 *    queued behind another waited until the operator re-selected it. The
 *    scheduler now runs on every state change.
 */

import {
  admitSpeech,
  clearQueue,
  completeOutputTurn as authorityCompleteOutputTurn,
  endOutputTurn as authorityEndOutputTurn,
  ensureAudioContext as authorityEnsureAudioContext,
  renewAudioContext as authorityRenewAudioContext,
  grantFloor,
  isFloorHolder as authorityIsFloorHolder,
  isVoicing as authorityIsVoicing,
  pump,
  setEndpointDucked as authoritySetEndpointDucked,
  setEndpointOutputMuted as authoritySetEndpointOutputMuted,
  stopAll,
  stopPlayback,
  subscribePlaybackObservers,
  subscribeReadingObservers as authoritySubscribeReadingObservers,
  type PlaybackObservers,
  type SpeechIdentity,
} from "./playback-authority";

export type FloorObservers = {
  onFloorChange: (conversationKey: string | null) => void;
  onQueueChange: (conversationKey: string, hasItems: boolean) => void;
  onOutputTurnChange: (conversationKey: string, active: boolean) => void;
  onItemChange?: PlaybackObservers['onItemChange'];
};

export function subscribeFloorObservers(next: FloorObservers): () => void {
  const bound: PlaybackObservers = {
    onFloorChange: next.onFloorChange,
    onQueueChange: next.onQueueChange,
    onOutputTurnChange: next.onOutputTurnChange,
    onItemChange: next.onItemChange,
  };
  return subscribePlaybackObservers(bound);
}

export const subscribeReadingObservers = authoritySubscribeReadingObservers;
export const ensureAudioContext = authorityEnsureAudioContext;
export const renewAudioContext = authorityRenewAudioContext;
export const isFloorHolder = authorityIsFloorHolder;
export const isVoicing = authorityIsVoicing;
export const setEndpointOutputMuted = authoritySetEndpointOutputMuted;
export const setEndpointDucked = authoritySetEndpointDucked;
export const endOutputTurn = authorityEndOutputTurn;
export const completeOutputTurn = authorityCompleteOutputTurn;

/**
 * Decode + admit a speech segment for `conversationKey`.
 *
 * `isFocused` is the door's historical arrival-time focus answer. It is now a
 * one-shot GRANT rather than the whole admission decision: an unfocused chunk
 * is still admitted and still ordered, and the scheduler asks about focus again
 * every time the floor moves. Sampling focus once, at arrival, is precisely
 * what stranded late audio permanently.
 *
 * `identity` carries the durable authority's own `sequence`/`speechId` when the
 * wire supplied them, which is what lets live playback and a later cursor
 * recovery collapse to one item instead of double-playing.
 */
export async function enqueueConversationAudio(
  conversationKey: string,
  base64Data: string,
  isFocused: boolean,
  terminal = false,
  voicingId?: string,
  identity?: SpeechIdentity,
): Promise<boolean> {
  if (isFocused) grantFloor(conversationKey);
  const item = await admitSpeech({
    conversationKey,
    identity,
    audio: base64Data,
    source: 'live',
    terminal,
    voicingId,
  });
  return item !== null && item.state !== 'failed';
}

/** Grant the floor if this conversation has anything owed a hearing. */
export function grantFloorTo(conversationKey: string): void {
  grantFloor(conversationKey);
}

/**
 * Stop this conversation's playback.
 *
 * Historically this drained and DELETED the queue. It now ends the sound and
 * retains the speech; `clearQueue` is the separate, deliberate verb for actually
 * discarding it.
 */
export function dropFloorFor(conversationKey: string): void {
  stopPlayback(conversationKey, 'operator');
}

/** Stop everything currently audible, retaining every segment. */
export function dropAllFloor(): void {
  stopAll('teardown');
}

/** Discard one conversation's retained speech. Deliberate; never a side effect. */
export function clearConversationSpeech(conversationKey: string): void {
  clearQueue(conversationKey);
}

/** Re-run the scheduler (focus changed, context resumed, a grant landed). */
export const rescheduleFloor = pump;
