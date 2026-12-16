'use client';

/**
 * The live-microphone port SHAPES, as this package's meter implements them.
 *
 * The reader-side declaration lives beside the sovereign status bar
 * (`@saint-elmo/control-dock-widgets/voice-signal-ports`); these structural
 * declarations are kept assignable to it, and the door's voice-signal binding
 * re-exports the reader's copy so a door still has one import site. A widget
 * package is UI and therefore not an allowed dependency here — the shapes are
 * declared structurally instead (types only; behavior exists exactly once, in
 * `voice-signal.ts`).
 */

export type VoiceSignalSnapshot = Readonly<{
  active: boolean;
  speaking: boolean;
  level: number;
  body: number;
  presence: number;
  transient: number;
  trail: readonly number[];
  sequence: number;
}>;

export type VoiceSignalPort = Readonly<{
  getSnapshot: () => VoiceSignalSnapshot;
  subscribe: (listener: () => void) => () => void;
}>;

export type VoiceIdGateReading = Readonly<{
  active: boolean;
  strategy?: string | null;
  similarity: number | null;
  threshold: number | null;
  accepted: boolean;
}>;

export type VoiceIdGateSnapshot = VoiceIdGateReading & Readonly<{
  strategy: string | null;
  sequence: number;
}>;

export type VoiceIdGatePort = Readonly<{
  getSnapshot: () => VoiceIdGateSnapshot;
  subscribe: (listener: () => void) => () => void;
}>;
