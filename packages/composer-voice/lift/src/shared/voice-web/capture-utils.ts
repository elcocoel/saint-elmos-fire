'use client';

/**
 * Frame-level capture mechanics shared by every capture session. One copy:
 * these previously existed twice (two capture paths each carried their
 * own), which is exactly the drift ADR-0109 closes.
 */

/** Encode one Float32 PCM frame for a JSON media event. */
export function f32ToB64(arr: Float32Array): string {
  const bytes = new Uint8Array(arr.buffer.slice(0));
  let bin = '';
  for (let i = 0; i < bytes.byteLength; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

/** Root-mean-square energy of one frame. */
export function rms(frame: Float32Array): number {
  let e = 0;
  for (let i = 0; i < frame.length; i++) e += frame[i] * frame[i];
  return Math.sqrt(e / frame.length);
}

export type RollingFrameBuffer = Readonly<{
  push: (frame: Float32Array) => void;
  recent: (n: number) => Float32Array[];
  clear: () => void;
}>;

/** A bounded pre-roll of copied frames, replayed on barge-in so the engine
 *  transcribes the START of an interruption captured while frames were being
 *  withheld during playback. */
export function createRollingFrameBuffer(max: number): RollingFrameBuffer {
  const frames: Float32Array[] = [];
  return {
    push(frame) {
      frames.push(Float32Array.from(frame));
      if (frames.length > max) frames.shift();
    },
    recent(n) {
      return frames.slice(Math.max(0, frames.length - n));
    },
    clear() {
      frames.length = 0;
    },
  };
}
