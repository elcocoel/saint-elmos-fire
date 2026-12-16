// fire host file: mounts the quiet-moment countdown beside the control dock (turn-quiet.ts),
// and, in a dev server only, its tuning panel and a player for the states without a microphone (TurnQuietDev.tsx,
// opened with `?dev=quiet` in the page's address).
'use client';

import { lazy, Suspense, useRef, useSyncExternalStore } from 'react';
import { useTurnQuietCountdown } from './turn-quiet';
import './turn-quiet.css';
import { turnQuietPlayer, type TurnQuietPlayerState } from './turn-quiet-player';

const DEV = process.env.NODE_ENV !== 'production';
const TurnQuietDev = DEV ? lazy(() => import('./TurnQuietDev')) : null;
const devRequested = (): boolean => {
  try { return DEV && new URLSearchParams(window.location.search).get('dev') === 'quiet'; } catch { return false; }
};

/** Beside the dock: drives the receding line from the detector's state (or the dev player's, while it plays). */
export function TurnQuiet({ state }: { state: string | null | undefined }) {
  const anchor = useRef<HTMLSpanElement>(null);
  const player = useTurnQuietPlayer();
  useTurnQuietCountdown(player ? player.state : state, anchor);
  return (
    <>
      <span ref={anchor} hidden />
      {TurnQuietDev && devRequested() ? <Suspense fallback={null}><TurnQuietDev /></Suspense> : null}
    </>
  );
}

const NO_PLAYER = (): TurnQuietPlayerState | null => null;
const noSubscribe = () => () => {};

/** The dev player's state while it plays, else null (always null in a release). */
export function useTurnQuietPlayer(): TurnQuietPlayerState | null {
  return useSyncExternalStore(
    DEV ? turnQuietPlayer.subscribe : noSubscribe,
    DEV ? turnQuietPlayer.get : NO_PLAYER,
    DEV ? turnQuietPlayer.get : NO_PLAYER,
  );
}

/**
 * The dock's voice facts, replaced by the dev player's while it plays: an open microphone in conversation mode, its
 * state word, and a made-up signal. Nothing reaches the engine; a release returns `vm` unchanged.
 */
export function withTurnQuietPlayer<T extends {
  isListening: boolean; micMuted: boolean; outputMuted: boolean; voiceMode: string; agentLiveState: unknown;
  voiceSignal: unknown; floorHolder?: unknown; audioInterruptEndpoint?: unknown; selectedSupportsVoice?: boolean;
}>(vm: T, player: TurnQuietPlayerState | null): T {
  if (!DEV || !player) return vm;
  return {
    ...vm,
    isListening: true,
    micMuted: false,
    outputMuted: false,
    voiceMode: 'conversation',
    agentLiveState: player.state,
    voiceSignal: turnQuietPlayer.signal,
    floorHolder: null,
    audioInterruptEndpoint: null,
    selectedSupportsVoice: true,
  };
}
