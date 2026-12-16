'use client';

/**
 * The port TYPES now live beside their reader — the sovereign status bar — and
 * The doors re-export them so one import site serves everything
 * voice-signal. One concept, one declaration; the meter below is the one
 * implementation of it, and that is what belongs here.
 */
export type {
  VoiceIdGatePort,
  VoiceIdGateReading,
  VoiceIdGateSnapshot,
  VoiceSignalPort,
  VoiceSignalSnapshot,
} from './signal-ports.ts';

import type {
  VoiceIdGatePort,
  VoiceIdGateReading,
  VoiceIdGateSnapshot,
  VoiceSignalPort,
  VoiceSignalSnapshot,
} from './signal-ports.ts';

export type VoiceSignalMeter = Readonly<{
  port: VoiceSignalPort;
  observeFrame: (
    frame: Float32Array,
    options: Readonly<{ sampleRate: number; echo: boolean }>,
  ) => void;
  reset: () => void;
}>;

export type VoiceIdGateSignal = Readonly<{
  port: VoiceIdGatePort;
  observe: (reading: VoiceIdGateReading) => void;
  reset: () => void;
}>;

export const VOICE_SIGNAL_TRAIL_LENGTH = 24;
const EMPTY_VOICE_SIGNAL_TRAIL = Object.freeze(
  Array.from({ length: VOICE_SIGNAL_TRAIL_LENGTH }, () => 0),
);

export const INACTIVE_VOICE_SIGNAL_SNAPSHOT: VoiceSignalSnapshot = Object.freeze({
  active: false,
  speaking: false,
  level: 0,
  body: 0,
  presence: 0,
  transient: 0,
  trail: EMPTY_VOICE_SIGNAL_TRAIL,
  sequence: 0,
});

export const INACTIVE_VOICE_SIGNAL_PORT: VoiceSignalPort = Object.freeze({
  getSnapshot: () => INACTIVE_VOICE_SIGNAL_SNAPSHOT,
  subscribe: () => () => {},
});

export const INACTIVE_VOICE_ID_GATE_SNAPSHOT: VoiceIdGateSnapshot = Object.freeze({
  active: false,
  strategy: null,
  similarity: null,
  threshold: null,
  accepted: false,
  sequence: 0,
});

export const INACTIVE_VOICE_ID_GATE_PORT: VoiceIdGatePort = Object.freeze({
  getSnapshot: () => INACTIVE_VOICE_ID_GATE_SNAPSHOT,
  subscribe: () => () => {},
});

export function createVoiceIdGateSignal(): VoiceIdGateSignal {
  let snapshot = INACTIVE_VOICE_ID_GATE_SNAPSHOT;
  const listeners = new Set<() => void>();

  const publish = (reading: VoiceIdGateReading) => {
    snapshot = Object.freeze({
      ...reading,
      strategy: reading.strategy ?? null,
      sequence: snapshot.sequence + 1,
    });
    for (const listener of listeners) listener();
  };

  return Object.freeze({
    port: Object.freeze({
      getSnapshot: () => snapshot,
      subscribe(listener: () => void) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    }),
    observe: publish,
    reset() {
      publish(INACTIVE_VOICE_ID_GATE_SNAPSHOT);
    },
  });
}

const clampUnit = (value: number): number => Math.max(0, Math.min(1, value));

function advanceTrail(trail: readonly number[], sample: number): readonly number[] {
  return Object.freeze([
    ...trail.slice(-(VOICE_SIGNAL_TRAIL_LENGTH - 1)),
    clampUnit(sample),
  ]);
}

function rmsToUnit(rms: number, floorDb: number, ceilingDb: number): number {
  if (rms <= 0.001) return 0;
  const db = 20 * Math.log10(rms);
  return clampUnit((db - floorDb) / (ceilingDb - floorDb));
}

function envelope(previous: number, target: number): number {
  const coefficient = target > previous ? 0.42 : 0.15;
  const next = previous + (target - previous) * coefficient;
  return next < 0.01 ? 0 : clampUnit(next);
}

/**
 * A capture-observing meter. It owns no microphone, AudioContext, route, or
 * lifetime claim: an existing audio owner hands it the exact frames that were
 * already routed to a voice session.
 */
export function createVoiceSignalMeter(): VoiceSignalMeter {
  let snapshot = INACTIVE_VOICE_SIGNAL_SNAPSHOT;
  let lowState = 0;
  let speechState = 0;
  const listeners = new Set<() => void>();

  const publish = (next: VoiceSignalSnapshot) => {
    snapshot = Object.freeze(next);
    for (const listener of listeners) listener();
  };

  const reset = () => {
    lowState = 0;
    speechState = 0;
    publish({
      ...INACTIVE_VOICE_SIGNAL_SNAPSHOT,
      sequence: snapshot.sequence + 1,
    });
  };

  const observeFrame: VoiceSignalMeter['observeFrame'] = (frame, options) => {
    const sequence = snapshot.sequence + 1;
    if (options.echo || frame.length === 0 || options.sampleRate <= 0) {
      lowState = 0;
      speechState = 0;
      publish({ ...INACTIVE_VOICE_SIGNAL_SNAPSHOT, active: true, sequence });
      return;
    }

    const lowCoefficient = 1 - Math.exp((-2 * Math.PI * 160) / options.sampleRate);
    const speechCoefficient = 1 - Math.exp((-2 * Math.PI * 1_600) / options.sampleRate);
    let totalEnergy = 0;
    let bodyEnergy = 0;
    let presenceEnergy = 0;

    for (const sample of frame) {
      lowState += lowCoefficient * (sample - lowState);
      speechState += speechCoefficient * (sample - speechState);
      const bodySample = speechState - lowState;
      const presenceSample = sample - speechState;
      totalEnergy += sample * sample;
      bodyEnergy += bodySample * bodySample;
      presenceEnergy += presenceSample * presenceSample;
    }

    const divisor = frame.length;
    const totalRms = Math.sqrt(totalEnergy / divisor);
    const bodyRms = Math.sqrt(bodyEnergy / divisor);
    const presenceRms = Math.sqrt(presenceEnergy / divisor);
    const traceLevel = rmsToUnit(totalRms, -54, -6);
    const traceBody = rmsToUnit(bodyRms, -58, -10);
    const tracePresence = rmsToUnit(presenceRms, -62, -12);
    const level = envelope(snapshot.level, rmsToUnit(totalRms, -60, -18));
    const body = envelope(snapshot.body, rmsToUnit(bodyRms, -64, -22));
    const presence = envelope(snapshot.presence, rmsToUnit(presenceRms, -68, -24));
    const transient = clampUnit(Math.max(0, level - snapshot.level) * 2.4);
    const speaking = level >= 0.08;
    const trailSample = speaking
      ? (
          traceLevel * 0.7
          + traceBody * 0.2
          + tracePresence * 0.1
        )
      : 0;

    publish({
      active: true,
      speaking,
      level,
      body,
      presence,
      transient,
      trail: advanceTrail(snapshot.trail, trailSample),
      sequence,
    });
  };

  return Object.freeze({
    port: Object.freeze({
      getSnapshot: () => snapshot,
      subscribe(listener: () => void) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    }),
    observeFrame,
    reset,
  });
}
