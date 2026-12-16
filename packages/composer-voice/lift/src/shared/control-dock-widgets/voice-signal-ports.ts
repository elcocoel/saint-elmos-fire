/**
 * The live-microphone ports, declared once, where the widget that reads them
 * lives. Fire authored these types beside its meter implementation, which was
 * correct while the only reader was Fire's own dock markup. The reader is now
 * the sovereign status bar, so the declaration moves with it and the door
 * re-exports it — one concept, one declaration.
 *
 * These are React `useSyncExternalStore` ports on purpose: the status bar
 * subscribes to microphone energy at its own cadence without any door having to
 * thread a per-frame value through render.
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

/** How a listening indicator is drawn. A surface picks one; none is silence. */
export type ListeningPresenceForm = "bloom" | "thread" | "array" | "flow";
