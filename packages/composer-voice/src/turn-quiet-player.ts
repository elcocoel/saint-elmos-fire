// fire host file, dev only: plays the detector's states at the end of a turn without a
// microphone, so the quiet-moment countdown (turn-quiet.ts) can be seen and tuned. Used by TurnQuietDev.tsx; a release
// never starts it. It feeds the dock a state word and a made-up voice signal; nothing goes to the engine.
import { VOICE_SIGNAL_TRAIL_LENGTH, type VoiceSignalPort, type VoiceSignalSnapshot } from '@/lib/voice/voice-signal';

export type TurnQuietPlayerState = Readonly<{ state: 'quiet' | 'speaking' | 'stopping'; scenario: string }>;
export type TurnQuietStep = Readonly<{ state: TurnQuietPlayerState['state']; seconds: number }>;

let playing: TurnQuietPlayerState | null = null;
let timers: ReturnType<typeof setTimeout>[] = [];
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

// The made-up signal: speech-like energy while `speaking`, the trail running out to silence otherwise.
let snapshot: VoiceSignalSnapshot = Object.freeze({
  active: true, speaking: false, level: 0, body: 0, presence: 0, transient: 0,
  trail: Object.freeze(new Array(VOICE_SIGNAL_TRAIL_LENGTH).fill(0)), sequence: 0,
});
const signalListeners = new Set<() => void>();
let signalTimer: ReturnType<typeof setInterval> | null = null;
function signalFrame() {
  const speaking = playing?.state === 'speaking';
  const t = performance.now() / 1000;
  const level = speaking ? 0.35 + 0.3 * Math.abs(Math.sin(t * 7.3)) * (0.6 + 0.4 * Math.sin(t * 2.1)) : 0;
  const trail = [...snapshot.trail.slice(1), level];
  snapshot = Object.freeze({
    active: true, speaking, level, body: level * 0.8, presence: level * 0.6, transient: speaking ? level * 0.3 : 0,
    trail: Object.freeze(trail), sequence: snapshot.sequence + 1,
  });
  signalListeners.forEach((l) => l());
}

export const turnQuietPlayer = Object.freeze({
  get: (): TurnQuietPlayerState | null => playing,
  subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
  signal: Object.freeze({
    getSnapshot: () => snapshot,
    subscribe: (listener: () => void) => { signalListeners.add(listener); return () => { signalListeners.delete(listener); }; },
  }) satisfies VoiceSignalPort,
  /** Plays the steps in order; the last one stays until `stop` or another `play`. */
  play(scenario: string, steps: readonly TurnQuietStep[]) {
    turnQuietPlayer.stop();
    if (!signalTimer) signalTimer = setInterval(signalFrame, 33);
    let at = 0;
    for (const step of steps) {
      timers.push(setTimeout(() => { playing = Object.freeze({ state: step.state, scenario }); emit(); }, at * 1000));
      at += step.seconds;
    }
  },
  stop() {
    timers.forEach(clearTimeout);
    timers = [];
    if (signalTimer) { clearInterval(signalTimer); signalTimer = null; }
    if (playing) { playing = null; emit(); }
  },
});
