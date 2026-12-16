// Lifted from: Saint Elmo Systems
// Mode: verbatim
// Modifications: none
import type { PlaybackState } from './floor-arbiter';
import type { SpeechSource } from '@/shared/voice-web/playback-authority';

export type MessagePlaybackProjection = {
  state: 'loading' | 'ready' | 'playing' | 'paused' | 'played' | 'stopped' | 'skipped' | 'failed';
  /**
   * WHOSE speech this is, and it changes what a control means.
   *
   * `ready` says two different things depending on it. A LIVE segment sitting
   * `ready` is about to be spoken: the scheduler owns it and the person is
   * waiting for it. A RECOVERED one is history that nothing will ever play
   * unless they ask. Rendering both as "Play" told the operator that a reply
   * already on its way was theirs to start — and it is the same conflation
   * ADR-0127 §8 ends on the scheduler's side, still live in the projection.
   *
   * `live` when ANY segment of the message is live: a message with one live
   * segment among recovered ones is a live obligation.
   */
  source: SpeechSource;
  failure?: string;
};

type PlaybackItemProjection = {
  state: PlaybackState;
  source: SpeechSource;
  failure?: string;
};

/** Collapse R7's ordered phrase segments into the one state a message presents. */
export function messagePlaybackState(
  items: readonly PlaybackItemProjection[],
): MessagePlaybackProjection | null {
  if (items.length === 0) return null;
  const source: SpeechSource = items.some((item) => item.source === 'live') ? 'live' : 'recovered';
  if (items.some((item) => item.state === 'playing')) return { state: 'playing', source };
  if (items.some((item) => item.state === 'paused')) return { state: 'paused', source };
  if (items.some((item) => item.state === 'fetching')) return { state: 'loading', source };
  if (items.some((item) => item.state === 'queued' || item.state === 'ready')) {
    return { state: 'ready', source };
  }
  const failed = items.find((item) => item.state === 'failed');
  if (failed) return { state: 'failed', source, ...(failed.failure ? { failure: failed.failure } : {}) };
  if (items.every((item) => item.state === 'skipped')) return { state: 'skipped', source };
  if (items.some((item) => item.state === 'stopped')) return { state: 'stopped', source };
  return { state: 'played', source };
}
