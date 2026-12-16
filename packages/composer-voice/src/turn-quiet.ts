// fire host file: the quiet moment at the end of a voice turn, drawn by the voice line.
//
// Once the middle line goes quiet because the user stopped speaking, it becomes a visual countdown: the
// line recedes towards the centre, and the moment it reaches the centre is the turn being sent. No word says it
// (status-bar-module-contract.ts).
//
// What the page knows (the engine is unchanged): the detector's state word, per audio frame. `stopping` starts at the
// voice detector's first dip; `quiet` comes when the turn is sent; `speaking` when the user speaks again. The engine's
// longest wait is `fallback_quiet_s` (6 s, engine/config.yaml), counted from the first quiet frame, about 0.5 s after
// the first dip; the turn detector can end it earlier at any moment, and the semantic gate can add up to 0.48 s. The
// page receives none of those numbers, so the countdown's timing is set here (`delay` + `duration`), and the early
// end and the spring back follow the state word.
//
// Drawn without touching the lifted wave: this writes CSS variables on the control dock (found from a hidden anchor
// beside it, as ComposerFit.tsx finds it), and turn-quiet.css scales Fire's flow wave (`.se-voice-signal-flow`) about its centre with them. One rAF loop, no
// React render per frame.
import { useEffect, useRef, useSyncExternalStore, type RefObject } from 'react';

export type TurnQuietEasing = 'linear' | 'ease-in' | 'ease-out' | 'ease-in-out';

export type TurnQuietSettings = Readonly<{
  /** `fallback`: reaches the centre at the engine's longest wait. `open`: recedes without a set end. */
  source: 'fallback' | 'open';
  /** Seconds the line stays full after the first dip (the engine starts counting at the first quiet frame). */
  delay: number;
  /** Seconds from the end of `delay` to the centre (`fallback`): the engine's 6 s. */
  duration: number;
  /** `open`: seconds for the line to lose about two thirds of its length. */
  openTau: number;
  easing: TurnQuietEasing;
  /** Milliseconds to the centre when the turn is sent before the countdown ends. */
  earlyMs: number;
  earlyEasing: TurnQuietEasing;
  /** Milliseconds back to full length when the user speaks again. */
  springMs: number;
  /** How far past full length the spring goes (0 = none). */
  springOvershoot: number;
  /** Milliseconds at the centre after the send, before the line comes back. */
  holdMs: number;
  /** Milliseconds for the line to grow back to full length after the send. */
  returnMs: number;
  /** Shortest length, in px, the line keeps at the centre (0 = it disappears). */
  endPx: number;
  /** 0..1: how much the line fades as it recedes. */
  fade: number;
}>;

export const TURN_QUIET_DEFAULTS: TurnQuietSettings = Object.freeze({
  source: 'fallback',
  delay: 0.5,
  duration: 6,
  openTau: 3,
  easing: 'linear',
  earlyMs: 180,
  earlyEasing: 'ease-out',
  springMs: 420,
  springOvershoot: 0.08,
  holdMs: 120,
  returnMs: 260,
  endPx: 2,
  fade: 0.35,
});

// Settings: the defaults above in a release; in a dev server the tuning panel (TurnQuietDev.tsx) may replace them.
let current: TurnQuietSettings = TURN_QUIET_DEFAULTS;
const listeners = new Set<() => void>();
export const turnQuietSettings = Object.freeze({
  get: (): TurnQuietSettings => current,
  set: (next: TurnQuietSettings) => { current = Object.freeze({ ...next }); listeners.forEach((l) => l()); },
  subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
});
export function useTurnQuietSettings(): TurnQuietSettings {
  return useSyncExternalStore(turnQuietSettings.subscribe, turnQuietSettings.get, turnQuietSettings.get);
}

export function ease(kind: TurnQuietEasing, t: number): number {
  const x = Math.max(0, Math.min(1, t));
  switch (kind) {
    case 'ease-in': return x * x * x;
    case 'ease-out': return 1 - (1 - x) ** 3;
    case 'ease-in-out': return x < 0.5 ? 4 * x * x * x : 1 - (-2 * x + 2) ** 3 / 2;
    default: return x;
  }
}

/** 0..1 to 0..1 past 1 and back: a spring with one overshoot (easeOutBack, scaled by `overshoot`). */
function spring(t: number, overshoot: number): number {
  const x = Math.max(0, Math.min(1, t));
  const s = overshoot * 20; // 0.08 -> 1.6, close to the classic 1.70158
  return 1 + (s + 1) * (x - 1) ** 3 + s * (x - 1) ** 2;
}

type Phase = 'full' | 'count' | 'complete' | 'hold' | 'return' | 'spring';
type Kind = 'quiet' | 'speaking' | 'idle';
const kindOf = (state: string | null | undefined): Kind =>
  state === 'stopping' || state === 'stop' ? 'quiet' : state === 'speaking' || state === 'starting' ? 'speaking' : 'idle';

/** The line's remaining length (1 full, 0 centre) for a phase that started at `from` with length `r0`. */
export function turnQuietLength(phase: Phase, elapsedMs: number, r0: number, s: TurnQuietSettings): number {
  switch (phase) {
    case 'count': {
      const t = elapsedMs / 1000 - s.delay;
      if (t <= 0) return r0;
      if (s.source === 'open') return r0 * Math.exp(-t / Math.max(0.1, s.openTau));
      return r0 * (1 - ease(s.easing, t / Math.max(0.1, s.duration)));
    }
    case 'complete': return r0 * (1 - ease(s.earlyEasing, s.earlyMs > 0 ? elapsedMs / s.earlyMs : 1));
    case 'hold': return 0;
    case 'return': return ease('ease-out', s.returnMs > 0 ? elapsedMs / s.returnMs : 1);
    case 'spring': return r0 + (1 - r0) * spring(s.springMs > 0 ? elapsedMs / s.springMs : 1, s.springOvershoot);
    default: return 1;
  }
}

/**
 * Follows the detector's state and writes `--fm-quiet-length` (0..1+) and `--fm-quiet-opacity` on `target`.
 * `stopping` counts down; `quiet` after it completes early; `speaking` springs back.
 */
export function useTurnQuietCountdown(state: string | null | undefined, anchor: RefObject<HTMLElement | null>) {
  const settings = useTurnQuietSettings();
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const machine = useRef<{ phase: Phase; since: number; r0: number; r: number; frame: number }>(
    { phase: 'full', since: 0, r0: 1, r: 1, frame: 0 },
  );

  const kind = kindOf(state);
  const previous = useRef<Kind>(kind);
  useEffect(() => {
    const m = machine.current;
    const was = previous.current;
    previous.current = kind;
    const now = performance.now();
    const go = (phase: Phase) => { m.phase = phase; m.since = now; m.r0 = m.r; };
    if (kind === 'quiet' && was !== 'quiet') go('count');
    else if (kind === 'speaking' && was === 'quiet') go('spring');
    else if (kind === 'idle' && was === 'quiet') go('complete');
    else return;
    if (!m.frame) m.frame = requestAnimationFrame(tick);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind]);

  function write(r: number) {
    const el = anchor.current?.parentElement?.querySelector<HTMLElement>('.se-control-dock');
    if (!el) return;
    const s = settingsRef.current;
    el.style.setProperty('--fm-quiet-length', r.toFixed(4));
    el.style.setProperty('--fm-quiet-end', String(Math.max(0, s.endPx)));
    el.style.setProperty('--fm-quiet-opacity', (1 - s.fade * (1 - Math.max(0, Math.min(1, r)))).toFixed(3));
    el.dataset.quietPhase = machine.current.phase;
  }

  function tick(now: number) {
    const m = machine.current;
    const s = settingsRef.current;
    const elapsed = now - m.since;
    m.r = turnQuietLength(m.phase, elapsed, m.r0, s);
    let done = false;
    if (m.phase === 'complete' && elapsed >= s.earlyMs) { m.phase = 'hold'; m.since = now; m.r = 0; }
    else if (m.phase === 'hold' && elapsed >= s.holdMs) { m.phase = 'return'; m.since = now; m.r0 = 0; }
    else if (m.phase === 'return' && elapsed >= s.returnMs) { m.phase = 'full'; m.r = 1; done = true; }
    else if (m.phase === 'spring' && elapsed >= s.springMs) { m.phase = 'full'; m.r = 1; done = true; }
    else if (m.phase === 'count' && s.source === 'fallback' && m.r <= 0) { m.r = 0; done = true; } // at the centre: waits for the send
    write(m.r);
    m.frame = done ? 0 : requestAnimationFrame(tick);
  }

  useEffect(() => () => { if (machine.current.frame) cancelAnimationFrame(machine.current.frame); }, []);
  // A settings change from the dev panel redraws the resting line at once.
  useEffect(() => { write(machine.current.r); }, [settings]);
}
